import test from "node:test";
import assert from "node:assert/strict";
import { calculateAngle, PushUpCounter } from "../static/js/pose-ai.js";
import { renderQrToCanvas } from "../static/js/qr.js";

test("calculateAngle computes 90° and 180° accurately", () => {
  const rightAngle = calculateAngle(
    { x: 0, y: 1 },
    { x: 0, y: 0 },
    { x: 1, y: 0 }
  );
  assert.ok(Math.abs(rightAngle - 90) < 0.01);

  const straight = calculateAngle(
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 2, y: 0 }
  );
  assert.ok(Math.abs(straight - 180) < 0.01);
});

test("PushUpCounter validates <= 90° reps and rejects shallow reps", () => {
  const counter = new PushUpCounter({
    targetDepthAngle: 90,
    smoothingAlpha: 1.0, // deterministic raw angle for test
    minRepDurationMs: 100,
  });

  // Start UP at 170°
  let res = counter.update(170, true, 1000);
  assert.equal(res.event, null);

  // Shallow push-up: descends only to 112° (not 90°!) then goes back up to 165°
  counter.update(130, true, 1100);
  counter.update(112, true, 1250);
  res = counter.update(165, true, 1450);
  assert.equal(res.event?.type, "invalid_rep");
  assert.equal(counter.validReps, 0);
  assert.equal(counter.invalidReps, 1);

  // Valid push-up: descends to 86° (<= 90°) then returns to 165°
  counter.update(128, true, 2000);
  const depthEv = counter.update(86, true, 2200);
  assert.equal(depthEv.event?.type, "depth_reached");

  const validEv = counter.update(165, true, 2450);
  assert.equal(validEv.event?.type, "valid_rep");
  assert.equal(counter.validReps, 1);
  assert.equal(counter.invalidReps, 1);
  assert.equal(counter.bestMinAngle, 86);
});

test("QR generator renders valid matrix on mock canvas", () => {
  const rects = [];
  const mockCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      fillStyle: "",
      fillRect: (x, y, w, h) => rects.push({ x, y, w, h }),
    }),
  };
  renderQrToCanvas(mockCanvas, "http://127.0.0.1:8765/?join=K9M4X2", 200);
  assert.ok(mockCanvas.width >= 100);
  assert.equal(mockCanvas.width, mockCanvas.height);
  assert.ok(rects.length > 50);
});
