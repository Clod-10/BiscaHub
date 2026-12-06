import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeInputScrollAdjustment,
  computeKeyboardMetrics,
} from './mobileKeyboard';

test('computeKeyboardMetrics detects visualViewport shrink as open virtual keyboard', () => {
  const metrics = computeKeyboardMetrics({
    layoutHeight: 844,
    visualHeight: 452,
    visualOffsetTop: 0,
    isTouchOrCompact: true,
    hasFocusedEditable: true,
  });

  assert.equal(metrics.keyboardActive, true);
  assert.equal(metrics.keyboardInsetPx, 392);
  assert.equal(metrics.effectiveViewportHeight, 452);
});

test('computeKeyboardMetrics applies conservative fallback inset on overlay mobile webviews when visualViewport does not shrink', () => {
  const metrics = computeKeyboardMetrics({
    layoutHeight: 844,
    visualHeight: 844,
    visualOffsetTop: 0,
    isTouchOrCompact: true,
    hasFocusedEditable: true,
  });

  assert.equal(metrics.keyboardActive, true);
  assert.ok(metrics.keyboardInsetPx >= 380);
  assert.ok(metrics.effectiveViewportHeight < 460);
});

test('computeKeyboardMetrics stays inactive on desktop when no virtual keyboard shrink occurs', () => {
  const metrics = computeKeyboardMetrics({
    layoutHeight: 900,
    visualHeight: 900,
    visualOffsetTop: 0,
    isTouchOrCompact: false,
    hasFocusedEditable: true,
  });

  assert.equal(metrics.keyboardActive, false);
  assert.equal(metrics.keyboardInsetPx, 0);
  assert.equal(metrics.effectiveViewportHeight, 900);
});

test('computeInputScrollAdjustment scrolls room-code and name inputs up into readable area above virtual keyboard', () => {
  // Room code input near bottom half of mobile screen (y = 510..552) with 452px visible above keyboard
  const delta = computeInputScrollAdjustment({
    inputTop: 510,
    inputBottom: 552,
    viewportTop: 0,
    viewportHeight: 452,
    keyboardActive: true,
  });

  assert.ok(delta > 300, `Expected positive downward page scroll to lift input, got ${delta}`);
  const newTop = 510 - delta;
  const newBottom = 552 - delta;
  assert.ok(newTop >= 20, `Input top ${newTop} must stay below top edge`);
  assert.ok(newBottom <= 452 - 60, `Input bottom ${newBottom} must sit comfortably above keyboard`);
});

test('computeInputScrollAdjustment avoids unnecessary scrolling when input is already cleanly centered above keyboard', () => {
  const delta = computeInputScrollAdjustment({
    inputTop: 150,
    inputBottom: 192,
    viewportTop: 0,
    viewportHeight: 452,
    keyboardActive: true,
  });

  assert.equal(delta, 0);
});
