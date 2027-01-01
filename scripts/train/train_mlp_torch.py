#!/usr/bin/env python3
"""PyTorch ResMLP trainer with exact bit-compatible Int16-Base64 export for src/games/rlMlp.ts.

Modes:
  --mode=groups     Train action-value Q/Bid ResMLP from DecisionGroup .bin shards (Huber + ListNet + PairwiseMargin).
  --mode=scalar     Train state world-value ResMLP from scalar .bin shards (Huber).
  --mode=swa        Average multiple .pt checkpoints and export Int16-Base64 JSON.
  --mode=self-test  Generate a random 3-layer residual LayerNorm MLP + test vectors for TS parity check.
"""
from __future__ import annotations

import argparse
import base64
import copy
import json
import math
import os
import struct
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

LEAKY_ALPHA = 0.05


def encode_quantized_tensor(arr: np.ndarray) -> Dict[str, object]:
    flat = np.asarray(arr, dtype=np.float32).reshape(-1)
    max_abs = float(np.max(np.abs(flat))) if flat.size > 0 else 0.0
    scale = (max_abs / 32767.0) if max_abs > 1e-12 else 1.0
    scale_f = float(f"{scale:.6e}")
    inv_scale = 1.0 / scale_f
    q = np.rint(flat * inv_scale)
    q = np.clip(q, -32767, 32767).astype("<i2")
    data_b64 = base64.b64encode(q.tobytes()).decode("ascii")
    return {"scale": scale_f, "data": data_b64}


class ResMlp(nn.Module):
    def __init__(self, input_dim: int, h1: int, h2: int, h3: int = 0) -> None:
        super().__init__()
        self.input_dim = input_dim
        self.hidden1 = h1
        self.hidden2 = h2
        self.hidden3 = h3
        self.residual12 = h1 == h2

        self.fc1 = nn.Linear(input_dim, h1)
        self.ln1 = nn.LayerNorm(h1, eps=1e-5)
        self.fc2 = nn.Linear(h1, h2)
        self.ln2 = nn.LayerNorm(h2, eps=1e-5)
        if h3 > 0:
            self.fc3 = nn.Linear(h2, h3)
            self.ln3 = nn.LayerNorm(h3, eps=1e-5)
            self.fc4 = nn.Linear(h3, 1)
        else:
            self.fc3 = nn.Linear(h2, 1)
            self.ln3 = None
            self.fc4 = None

        for m in self.modules():
            if isinstance(m, nn.Linear):
                nn.init.kaiming_uniform_(m.weight, a=LEAKY_ALPHA, nonlinearity="leaky_relu")
                nn.init.zeros_(m.bias)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x1 = F.leaky_relu(self.ln1(self.fc1(x)), negative_slope=LEAKY_ALPHA)
        x2_pre = self.ln2(self.fc2(x1))
        if self.residual12:
            x2_pre = x2_pre + x1
        x2 = F.leaky_relu(x2_pre, negative_slope=LEAKY_ALPHA)
        if self.hidden3 > 0 and self.ln3 is not None and self.fc4 is not None:
            x3 = F.leaky_relu(self.ln3(self.fc3(x2)), negative_slope=LEAKY_ALPHA)
            return self.fc4(x3).squeeze(-1)
        return self.fc3(x2).squeeze(-1)

    def export_quantized(self) -> Dict[str, object]:
        out: Dict[str, object] = {
            "inputDim": self.input_dim,
            "hidden1": self.hidden1,
            "hidden2": self.hidden2,
            "outputDim": 1,
            "residual12": self.residual12,
            "w1": encode_quantized_tensor(self.fc1.weight.detach().cpu().numpy()),
            "b1": encode_quantized_tensor(self.fc1.bias.detach().cpu().numpy()),
            "w2": encode_quantized_tensor(self.fc2.weight.detach().cpu().numpy()),
            "b2": encode_quantized_tensor(self.fc2.bias.detach().cpu().numpy()),
            "w3": encode_quantized_tensor(self.fc3.weight.detach().cpu().numpy()),
            "b3": encode_quantized_tensor(self.fc3.bias.detach().cpu().numpy()),
            "ln1g": encode_quantized_tensor(self.ln1.weight.detach().cpu().numpy()),
            "ln1b": encode_quantized_tensor(self.ln1.bias.detach().cpu().numpy()),
            "ln2g": encode_quantized_tensor(self.ln2.weight.detach().cpu().numpy()),
            "ln2b": encode_quantized_tensor(self.ln2.bias.detach().cpu().numpy()),
        }
        if self.hidden3 > 0 and self.ln3 is not None and self.fc4 is not None:
            out["hidden3"] = self.hidden3
            out["w4"] = encode_quantized_tensor(self.fc4.weight.detach().cpu().numpy())
            out["b4"] = encode_quantized_tensor(self.fc4.bias.detach().cpu().numpy())
            out["ln3g"] = encode_quantized_tensor(self.ln3.weight.detach().cpu().numpy())
            out["ln3b"] = encode_quantized_tensor(self.ln3.bias.detach().cpu().numpy())
        return out


def atomic_write_json(path: str, payload: object) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    tmp.replace(p)


def atomic_save_pt(path: str, model: ResMlp) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp")
    torch.save(
        {
            "meta": {
                "inputDim": model.input_dim,
                "hidden1": model.hidden1,
                "hidden2": model.hidden2,
                "hidden3": model.hidden3,
            },
            "state_dict": model.state_dict(),
        },
        tmp,
    )
    tmp.replace(p)


def load_pt_into(path: str, input_dim: int, h1: int, h2: int, h3: int) -> ResMlp:
    ckpt = torch.load(path, map_location="cpu", weights_only=True)
    meta = ckpt.get("meta", {})
    if (
        meta.get("inputDim") != input_dim
        or meta.get("hidden1") != h1
        or meta.get("hidden2") != h2
        or meta.get("hidden3") != h3
    ):
        raise ValueError(f"Checkpoint arch mismatch in {path}: {meta} vs ({input_dim},{h1},{h2},{h3})")
    model = ResMlp(input_dim, h1, h2, h3)
    model.load_state_dict(ckpt["state_dict"])
    return model


def read_groups_bin(path: str, dim: int, frac: float = 1.0, rng: Optional[np.random.Generator] = None) -> List[Tuple[np.ndarray, np.ndarray]]:
    if not os.path.exists(path) or os.path.getsize(path) <= 4:
        return []
    raw = Path(path).read_bytes()
    count = struct.unpack_from("<i", raw, 0)[0]
    off = 4
    groups: List[Tuple[np.ndarray, np.ndarray]] = []
    for _ in range(count):
        m = struct.unpack_from("<i", raw, off)[0]
        off += 4
        f_len = m * dim
        f_bytes = f_len * 4
        t_bytes = m * 4
        if frac >= 1.0 or (rng is not None and rng.random() < frac):
            feats = np.frombuffer(raw, dtype="<f4", count=f_len, offset=off).reshape(m, dim).copy()
            targs = np.frombuffer(raw, dtype="<f4", count=m, offset=off + f_bytes).copy()
            groups.append((feats, targs))
        off += f_bytes + t_bytes
    return groups


def read_scalar_bin(path: str, dim: int, frac: float = 1.0, rng: Optional[np.random.Generator] = None) -> Tuple[np.ndarray, np.ndarray]:
    if not os.path.exists(path) or os.path.getsize(path) <= 4:
        return np.empty((0, dim), dtype=np.float32), np.empty((0,), dtype=np.float32)
    raw = Path(path).read_bytes()
    count = struct.unpack_from("<i", raw, 0)[0]
    if count <= 0:
        return np.empty((0, dim), dtype=np.float32), np.empty((0,), dtype=np.float32)
    f_bytes = count * dim * 4
    feats = np.frombuffer(raw, dtype="<f4", count=count * dim, offset=4).reshape(count, dim)
    targs = np.frombuffer(raw, dtype="<f4", count=count, offset=4 + f_bytes)
    if frac < 1.0 and rng is not None:
        keep = max(1, int(count * frac))
        idx = rng.choice(count, size=min(count, keep), replace=False)
        return feats[idx].copy(), targs[idx].copy()
    return feats.copy(), targs.copy()


def load_list_with_replay(spec_main: str, spec_replay: str) -> List[Tuple[str, float]]:
    items: List[Tuple[str, float]] = []
    if spec_main:
        for p in spec_main.split(","):
            p = p.strip()
            if p:
                items.append((p, 1.0))
    if spec_replay:
        for entry in spec_replay.split(","):
            entry = entry.strip()
            if not entry:
                continue
            if ":" in entry:
                p, f_str = entry.rsplit(":", 1)
                items.append((p.strip(), float(f_str)))
            else:
                items.append((entry, 1.0))
    return items


def pack_groups_to_tensors(
    groups: List[Tuple[np.ndarray, np.ndarray]]
) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """Packs variable-size decision groups into padded tensors (N, M_max, D)."""
    n = len(groups)
    m_max = max(g[0].shape[0] for g in groups)
    dim = groups[0][0].shape[1]
    x = np.zeros((n, m_max, dim), dtype=np.float32)
    y = np.zeros((n, m_max), dtype=np.float32)
    mask = np.zeros((n, m_max), dtype=np.bool_)
    for i, (f, t) in enumerate(groups):
        m = f.shape[0]
        x[i, :m, :] = f
        y[i, :m] = t
        mask[i, :m] = True
    return torch.from_numpy(x), torch.from_numpy(y), torch.from_numpy(mask)


def group_loss_fn(
    pred: torch.Tensor,
    target: torch.Tensor,
    mask: torch.Tensor,
    sign: float,
) -> torch.Tensor:
    # 1. Calibrated value Huber regression on valid actions (keeps Q-scale aligned with PIMC)
    valid_pred = pred[mask]
    valid_targ = target[mask]
    val_huber = F.smooth_l1_loss(valid_pred, valid_targ, beta=1.5)

    # 2. Group-centered advantage Huber + mild regret-weighted pairwise margin on groups with >= 2 actions
    counts = mask.sum(dim=1)
    multi = counts >= 2
    if not bool(multi.any()):
        return 0.35 * val_huber

    pm = pred[multi]
    tm = target[multi]
    mm = mask[multi]
    m_float = mm.float()
    denom_cnt = m_float.sum(dim=1, keepdim=True).clamp(min=1.0)

    mean_p = (pm * m_float).sum(dim=1, keepdim=True) / denom_cnt
    mean_t = (tm * m_float).sum(dim=1, keepdim=True) / denom_cnt
    adv_diff = ((pm - mean_p) - (tm - mean_t)) * m_float
    adv_elem = F.smooth_l1_loss(adv_diff, torch.zeros_like(adv_diff), beta=1.0, reduction="none") * m_float
    adv_huber = (adv_elem.sum(dim=1) / denom_cnt.squeeze(1)).mean()

    neg_inf = -1e9
    st_raw = (sign * tm).masked_fill(~mm, neg_inf)
    best_idx = st_raw.argmax(dim=1, keepdim=True)
    t_best = torch.gather(sign * tm, 1, best_idx)
    p_best = torch.gather(sign * pm, 1, best_idx)
    regret = (t_best - sign * tm).clamp(min=0.0) * m_float
    pair_hinge = F.relu(0.04 - (p_best - sign * pm)) * regret
    r_denom = regret.sum(dim=1).clamp(min=1e-6)
    pairwise = (pair_hinge.sum(dim=1) / r_denom).mean()

    # 3. Regret-calibrated ListNet KL loss (temp=0.25) over valid actions
    temp = 0.25
    t_logits = (sign * tm / temp).masked_fill(~mm, neg_inf)
    p_logits = (sign * pm / temp).masked_fill(~mm, neg_inf)
    q_target = F.softmax(t_logits, dim=1).masked_fill(~mm, 0.0)
    log_p = F.log_softmax(p_logits, dim=1)
    log_q = torch.log(q_target.clamp(min=1e-8))
    listnet_kl = -(q_target * (log_p - log_q)).masked_fill(~mm, 0.0).sum(dim=1).mean()

    return 0.35 * val_huber + 1.0 * adv_huber + 0.15 * listnet_kl + 0.15 * pairwise


@torch.no_grad()
def eval_groups(
    model: ResMlp,
    x: torch.Tensor,
    y: torch.Tensor,
    mask: torch.Tensor,
    sign: float,
    target_scale: float,
    batch_size: int = 1024,
) -> Tuple[float, float, float]:
    model.eval()
    n = x.shape[0]
    loss_sum = 0.0
    top1_hits = 0
    top1_total = 0
    regret_sum = 0.0
    for s in range(0, n, batch_size):
        xb = x[s : s + batch_size]
        yb = y[s : s + batch_size]
        mb = mask[s : s + batch_size]
        bsz, mmax, dim = xb.shape
        pb = model(xb.reshape(bsz * mmax, dim)).reshape(bsz, mmax)
        loss = group_loss_fn(pb, yb, mb, sign)
        loss_sum += float(loss.item()) * bsz

        sp = (sign * pb).masked_fill(~mb, -1e9)
        st = (sign * yb).masked_fill(~mb, -1e9)
        pred_best = sp.argmax(dim=1)
        true_best = st.argmax(dim=1)
        top1_hits += int((pred_best == true_best).sum().item())
        top1_total += bsz
        t_chosen = torch.gather(sign * yb, 1, pred_best.unsqueeze(1)).squeeze(1)
        t_opt = torch.gather(sign * yb, 1, true_best.unsqueeze(1)).squeeze(1)
        regret_sum += float(((t_opt - t_chosen) * target_scale).clamp(min=0.0).sum().item())

    return loss_sum / max(1, n), top1_hits / max(1, top1_total), regret_sum / max(1, top1_total)


def update_ema(ema_model: ResMlp, model: ResMlp, decay: float = 0.995) -> None:
    with torch.no_grad():
        for ep, mp in zip(ema_model.parameters(), model.parameters()):
            ep.mul_(decay).add_(mp, alpha=1.0 - decay)


def train_groups(args: argparse.Namespace) -> None:
    sign = 1.0 if args.sense == "max" else -1.0
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    if args.threads > 0:
        torch.set_num_threads(args.threads)

    files = load_list_with_replay(args.shards, args.replay)
    all_groups: List[Tuple[np.ndarray, np.ndarray]] = []
    for p, frac in files:
        all_groups.extend(read_groups_bin(p, args.inputDim, frac, rng))
    if len(all_groups) < 4:
        raise RuntimeError(f"Not enough training groups ({len(all_groups)}) for {args.outJson}")

    perm = rng.permutation(len(all_groups))
    val_n = max(1, min(len(all_groups) // 10, 20000))
    val_groups = [all_groups[i] for i in perm[:val_n]]
    tr_groups = [all_groups[i] for i in perm[val_n:]]

    x_tr, y_tr, m_tr = pack_groups_to_tensors(tr_groups)
    x_va, y_va, m_va = pack_groups_to_tensors(val_groups)

    if args.initPt and os.path.exists(args.initPt):
        model = load_pt_into(args.initPt, args.inputDim, args.h1, args.h2, args.h3)
    else:
        model = ResMlp(args.inputDim, args.h1, args.h2, args.h3)
    ema = copy.deepcopy(model)

    init_loss, init_top1, init_reg = eval_groups(model, x_va, y_va, m_va, sign, args.targetScale)
    print(
        f"  [Init] groups={len(tr_groups)} train / {len(val_groups)} val | valLoss={init_loss:.4f} top1={init_top1 * 100:.1f}% regret={init_reg:.3f}",
        flush=True,
    )
    print(
        f"  Epoch 0/{args.epochs} (lr={args.lrMax:.2e}) | valLoss={init_loss:.4f} top1={init_top1 * 100:.1f}% regret={init_reg:.3f}",
        flush=True,
    )

    opt = torch.optim.AdamW(model.parameters(), lr=args.lrMax, weight_decay=2e-4)
    use_warmup = args.epochs >= 4
    warmup_epochs = 2 if use_warmup else 0
    if use_warmup:
        def lr_lambda(ep_idx: int) -> float:
            if ep_idx == 0:
                return 0.35
            if ep_idx == 1:
                return 1.0
            progress = float(ep_idx - warmup_epochs + 1) / float(max(1, args.epochs - warmup_epochs + 1))
            cosine = 0.5 * (1.0 + math.cos(math.pi * min(1.0, max(0.0, progress))))
            min_ratio = float(args.lrMin) / max(1e-12, float(args.lrMax))
            return min_ratio + (1.0 - min_ratio) * cosine
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda=lr_lambda)
    else:
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, args.epochs), eta_min=args.lrMin)

    best_loss = init_loss
    best_state = copy.deepcopy(ema.state_dict())
    batch_size = args.batchSize
    n_tr = x_tr.shape[0]

    for ep in range(1, args.epochs + 1):
        model.train()
        order = torch.randperm(n_tr)
        for s in range(0, n_tr, batch_size):
            idx = order[s : s + batch_size]
            xb = x_tr[idx]
            yb = y_tr[idx]
            mb = m_tr[idx]
            bsz, mmax, dim = xb.shape
            opt.zero_grad(set_to_none=True)
            pb = model(xb.reshape(bsz * mmax, dim)).reshape(bsz, mmax)
            loss = group_loss_fn(pb, yb, mb, sign)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
            update_ema(ema, model, decay=0.995)

        cur_lr = opt.param_groups[0]["lr"]
        sched.step()

        va_loss, va_top1, va_reg = eval_groups(ema, x_va, y_va, m_va, sign, args.targetScale)
        raw_loss, raw_top1, raw_reg = eval_groups(model, x_va, y_va, m_va, sign, args.targetScale)
        if raw_loss < va_loss:
            cand_loss, cand_top1, cand_reg, cand_state = raw_loss, raw_top1, raw_reg, model.state_dict()
        else:
            cand_loss, cand_top1, cand_reg, cand_state = va_loss, va_top1, va_reg, ema.state_dict()

        if cand_loss < best_loss:
            best_loss = cand_loss
            best_state = copy.deepcopy(cand_state)

        if ep % 2 == 0 or ep == args.epochs:
            print(
                f"  Epoch {ep}/{args.epochs} (lr={cur_lr:.2e}) | valLoss={cand_loss:.4f} top1={cand_top1 * 100:.1f}% regret={cand_reg:.3f}",
                flush=True,
            )

    model.load_state_dict(best_state)
    atomic_save_pt(args.outPt, model)
    atomic_write_json(args.outJson, model.export_quantized())


def train_scalar(args: argparse.Namespace) -> None:
    rng = np.random.default_rng(args.seed)
    torch.manual_seed(args.seed)
    if args.threads > 0:
        torch.set_num_threads(args.threads)

    files = load_list_with_replay(args.shards, args.replay)
    f_list: List[np.ndarray] = []
    t_list: List[np.ndarray] = []
    for p, frac in files:
        fx, tx = read_scalar_bin(p, args.inputDim, frac, rng)
        if fx.shape[0] > 0:
            f_list.append(fx)
            t_list.append(tx)
    if not f_list:
        raise RuntimeError(f"No scalar samples loaded for {args.outJson}")

    x_all = np.concatenate(f_list, axis=0)
    y_all = np.concatenate(t_list, axis=0)
    perm = rng.permutation(x_all.shape[0])
    val_n = max(1, min(x_all.shape[0] // 10, 20000))
    x_va = torch.from_numpy(x_all[perm[:val_n]])
    y_va = torch.from_numpy(y_all[perm[:val_n]])
    x_tr = torch.from_numpy(x_all[perm[val_n:]])
    y_tr = torch.from_numpy(y_all[perm[val_n:]])

    if args.initPt and os.path.exists(args.initPt):
        model = load_pt_into(args.initPt, args.inputDim, args.h1, args.h2, args.h3)
    else:
        model = ResMlp(args.inputDim, args.h1, args.h2, args.h3)
    ema = copy.deepcopy(model)

    @torch.no_grad()
    def eval_s(m: ResMlp) -> Tuple[float, float]:
        m.eval()
        ls = 0.0
        mae_s = 0.0
        n = x_va.shape[0]
        for s in range(0, n, 2048):
            pb = m(x_va[s : s + 2048])
            yb = y_va[s : s + 2048]
            ls += float(F.smooth_l1_loss(pb, yb, beta=0.5).item()) * pb.shape[0]
            mae_s += float((pb - yb).abs().sum().item())
        return ls / max(1, n), (mae_s / max(1, n)) * args.targetScale

    best_loss, init_mae = eval_s(model)
    best_state = copy.deepcopy(model.state_dict())
    print(f"  [scalar] Epoch 0/{args.epochs} | valLoss={best_loss:.4f} mae={init_mae:.3f}", flush=True)

    opt = torch.optim.AdamW(model.parameters(), lr=args.lrMax, weight_decay=2e-4)
    use_warmup = args.epochs >= 4
    warmup_epochs = 2 if use_warmup else 0
    if use_warmup:
        def lr_lambda(ep_idx: int) -> float:
            if ep_idx == 0:
                return 0.35
            if ep_idx == 1:
                return 1.0
            progress = float(ep_idx - warmup_epochs + 1) / float(max(1, args.epochs - warmup_epochs + 1))
            cosine = 0.5 * (1.0 + math.cos(math.pi * min(1.0, max(0.0, progress))))
            min_ratio = float(args.lrMin) / max(1e-12, float(args.lrMax))
            return min_ratio + (1.0 - min_ratio) * cosine
        sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda=lr_lambda)
    else:
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, args.epochs), eta_min=args.lrMin)
    batch_size = max(512, args.batchSize)
    n_tr = x_tr.shape[0]

    for ep in range(1, args.epochs + 1):
        model.train()
        order = torch.randperm(n_tr)
        for s in range(0, n_tr, batch_size):
            idx = order[s : s + batch_size]
            opt.zero_grad(set_to_none=True)
            pb = model(x_tr[idx])
            loss = F.smooth_l1_loss(pb, y_tr[idx], beta=0.5)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
            update_ema(ema, model, decay=0.995)
        cur_lr = opt.param_groups[0]["lr"]
        sched.step()

        e_loss, e_mae = eval_s(ema)
        r_loss, r_mae = eval_s(model)
        if r_loss < e_loss:
            cl, cm, cs = r_loss, r_mae, model.state_dict()
        else:
            cl, cm, cs = e_loss, e_mae, ema.state_dict()
        if cl < best_loss:
            best_loss = cl
            best_state = copy.deepcopy(cs)
        if ep % 2 == 0 or ep == args.epochs:
            print(f"  [scalar] Epoch {ep}/{args.epochs} (lr={cur_lr:.2e}) | valLoss={cl:.4f} mae={cm:.3f}", flush=True)

    model.load_state_dict(best_state)
    atomic_save_pt(args.outPt, model)
    atomic_write_json(args.outJson, model.export_quantized())


def run_swa(args: argparse.Namespace) -> None:
    paths = [p.strip() for p in args.inputs.split(",") if p.strip() and os.path.exists(p.strip())]
    if not paths:
        raise RuntimeError("No input .pt files for --mode=swa")
    ckpts = [torch.load(p, map_location="cpu", weights_only=True) for p in paths]
    meta = ckpts[0]["meta"]
    model = ResMlp(meta["inputDim"], meta["hidden1"], meta["hidden2"], meta["hidden3"])
    avg_sd: Dict[str, torch.Tensor] = {}
    for k in ckpts[0]["state_dict"].keys():
        acc = ckpts[0]["state_dict"][k].float().clone()
        for c in ckpts[1:]:
            acc += c["state_dict"][k].float()
        avg_sd[k] = acc / float(len(ckpts))
    model.load_state_dict(avg_sd)
    atomic_save_pt(args.outPt, model)
    atomic_write_json(args.outJson, model.export_quantized())
    print(f"  [swa] Averaged {len(ckpts)} checkpoints -> {args.outJson}", flush=True)


def run_self_test(args: argparse.Namespace) -> None:
    torch.manual_seed(2026)
    model = ResMlp(20, 16, 16, 8)
    model.eval()
    rng = np.random.default_rng(2026)
    xs = rng.normal(0.0, 1.0, size=(8, 20)).astype(np.float32)
    with torch.no_grad():
        ys = model(torch.from_numpy(xs)).numpy().astype(np.float64)
    payload = {
        "weights": model.export_quantized(),
        "inputs": xs.tolist(),
        "outputs": ys.tolist(),
    }
    atomic_write_json(args.outJson, payload)
    print(f"[self-test] Exported parity payload -> {args.outJson}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", required=True, choices=["groups", "scalar", "swa", "self-test"])
    parser.add_argument("--shards", default="")
    parser.add_argument("--replay", default="")
    parser.add_argument("--inputs", default="")
    parser.add_argument("--initPt", default="")
    parser.add_argument("--outPt", default="")
    parser.add_argument("--outJson", default="")
    parser.add_argument("--inputDim", type=int, default=0)
    parser.add_argument("--h1", type=int, default=256)
    parser.add_argument("--h2", type=int, default=256)
    parser.add_argument("--h3", type=int, default=128)
    parser.add_argument("--sense", default="max", choices=["max", "min"])
    parser.add_argument("--targetScale", type=float, default=1.0)
    parser.add_argument("--epochs", type=int, default=10)
    parser.add_argument("--batchSize", type=int, default=512)
    parser.add_argument("--lrMax", type=float, default=1.2e-3)
    parser.add_argument("--lrMin", type=float, default=1.0e-4)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--threads", type=int, default=0)
    args = parser.parse_args()

    if args.mode == "groups":
        train_groups(args)
    elif args.mode == "scalar":
        train_scalar(args)
    elif args.mode == "swa":
        run_swa(args)
    elif args.mode == "self-test":
        run_self_test(args)


if __name__ == "__main__":
    main()
