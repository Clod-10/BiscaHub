import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeStandingsBadgePopoverLayout,
  resolveStandingsAwardDetail,
} from './StandingsBadges';
import { PIRATE_AWARD_DEFINITIONS } from '../../games/bisca/biscaEngine';
import { TRESSETTE_AWARD_DEFINITIONS } from '../../games/tressette/tressetteEngine';

test('resolveStandingsAwardDetail returns canonical descriptions, counter titles, and extra details cleanly', () => {
  const attonnato = resolveStandingsAwardDetail(
    { id: 'attonnato', label: 'Attonnato', description: 'Beffato di misura (2x)', count: 2 },
    PIRATE_AWARD_DEFINITIONS,
    'x2'
  );
  assert.equal(attonnato.title, 'Attonnato x2');
  assert.equal(
    attonnato.description,
    PIRATE_AWARD_DEFINITIONS.find((d) => d.id === 'attonnato')!.description
  );
  assert.equal(attonnato.detail, undefined);

  const kamikaze = resolveStandingsAwardDetail(
    {
      id: 'kamikaze',
      label: 'Kamikaze',
      description: '67% delle carte dichiarate (6/9 in 3 round)',
    },
    PIRATE_AWARD_DEFINITIONS,
    null
  );
  assert.equal(kamikaze.title, 'Kamikaze');
  assert.equal(
    kamikaze.description,
    PIRATE_AWARD_DEFINITIONS.find((d) => d.id === 'kamikaze')!.description
  );
  assert.equal(kamikaze.detail, '67% delle carte dichiarate (6/9 in 3 round)');

  const reBoschi = resolveStandingsAwardDetail(
    {
      id: 're_dei_boschi',
      label: 'Re dei Boschi',
      description: 'Prende più Assi di Bastoni di tutti (3)',
    },
    TRESSETTE_AWARD_DEFINITIONS,
    null
  );
  assert.equal(reBoschi.title, 'Re dei Boschi');
  assert.equal(reBoschi.description, 'Prende più Assi di Bastoni di tutti (3)');
  assert.equal(reBoschi.detail, undefined);
});

test('computeStandingsBadgePopoverLayout centers, clamps on 320px screens, and flips above near bottom edge', () => {
  // Centered bottom placement on desktop
  const center = computeStandingsBadgePopoverLayout({
    anchorRect: { left: 460, top: 200, right: 540, bottom: 222, width: 80, height: 22 },
    viewportWidth: 1024,
    viewportHeight: 768,
  });
  assert.equal(center.placement, 'bottom');
  assert.equal(center.width, 248);
  assert.equal(center.left, 376);
  assert.equal(center.top, 229);
  assert.equal(center.arrowLeft, 124);

  // Left-edge clamping on narrow 320px mobile screen
  const leftEdge = computeStandingsBadgePopoverLayout({
    anchorRect: { left: 8, top: 180, right: 72, bottom: 202, width: 64, height: 22 },
    viewportWidth: 320,
    viewportHeight: 640,
  });
  assert.equal(leftEdge.placement, 'bottom');
  assert.equal(leftEdge.left, 12);
  assert.ok(leftEdge.left + leftEdge.width <= 320 - 12);
  assert.ok(leftEdge.arrowLeft >= 14 && leftEdge.arrowLeft <= leftEdge.width - 14);

  // Right-edge clamping on narrow 320px mobile screen
  const rightEdge = computeStandingsBadgePopoverLayout({
    anchorRect: { left: 260, top: 180, right: 312, bottom: 202, width: 52, height: 22 },
    viewportWidth: 320,
    viewportHeight: 640,
  });
  assert.equal(rightEdge.placement, 'bottom');
  assert.equal(rightEdge.left + rightEdge.width, 320 - 12);
  assert.ok(rightEdge.arrowLeft >= 14 && rightEdge.arrowLeft <= rightEdge.width - 14);

  // Automatic flip above when close to bottom viewport edge
  const nearBottom = computeStandingsBadgePopoverLayout({
    anchorRect: { left: 120, top: 590, right: 190, bottom: 612, width: 70, height: 22 },
    viewportWidth: 360,
    viewportHeight: 640,
  });
  assert.equal(nearBottom.placement, 'top');
  assert.equal(nearBottom.bottom, 640 - (590 - 7));
});
