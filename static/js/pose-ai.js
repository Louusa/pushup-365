/**
 * AI Pose Detection & 90-degree Elbow Push-up Validator using MediaPipe PoseLandmarker.
 */

const MEDIAPIPE_BUNDLE_URL =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs";
const MEDIAPIPE_WASM_DIR =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm";
const POSE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

export function calculateAngle(a, b, c) {
  if (!a || !b || !c) return null;
  const v1x = a.x - b.x;
  const v1y = a.y - b.y;
  const v2x = c.x - b.x;
  const v2y = c.y - b.y;
  const mag1 = Math.hypot(v1x, v1y);
  const mag2 = Math.hypot(v2x, v2y);
  if (mag1 < 1e-5 || mag2 < 1e-5) return null;
  const dot = v1x * v2x + v1y * v2y;
  const cos = Math.max(-1, Math.min(1, dot / (mag1 * mag2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function vis(lm) {
  if (!lm) return 0;
  return typeof lm.visibility === "number" ? lm.visibility : 1;
}

/**
 * Extracts active elbow angle and push-up posture readiness from 33 MediaPipe landmarks.
 */
export function evaluatePushUpFrame(landmarks, { requirePosture = true } = {}) {
  if (!landmarks || landmarks.length < 29) {
    return {
      detected: false,
      elbowAngle: null,
      leftAngle: null,
      rightAngle: null,
      activeSide: null,
      inPosture: false,
      postureHint: "Place-toi face ou de profil devant la caméra",
    };
  }

  const lShoulder = landmarks[11];
  const rShoulder = landmarks[12];
  const lElbow = landmarks[13];
  const rElbow = landmarks[14];
  const lWrist = landmarks[15];
  const rWrist = landmarks[16];
  const lHip = landmarks[23];
  const rHip = landmarks[24];

  const leftVis = Math.min(vis(lShoulder), vis(lElbow), vis(lWrist));
  const rightVis = Math.min(vis(rShoulder), vis(rElbow), vis(rWrist));

  const leftAngle = leftVis >= 0.35 ? calculateAngle(lShoulder, lElbow, lWrist) : null;
  const rightAngle = rightVis >= 0.35 ? calculateAngle(rShoulder, rElbow, rWrist) : null;

  let elbowAngle = null;
  let activeSide = null;
  if (leftAngle !== null && rightAngle !== null) {
    // Average if both arms clearly visible; otherwise favor clearer side
    if (Math.abs(leftVis - rightVis) < 0.2) {
      elbowAngle = (leftAngle + rightAngle) / 2;
      activeSide = "both";
    } else if (leftVis > rightVis) {
      elbowAngle = leftAngle;
      activeSide = "left";
    } else {
      elbowAngle = rightAngle;
      activeSide = "right";
    }
  } else if (leftAngle !== null) {
    elbowAngle = leftAngle;
    activeSide = "left";
  } else if (rightAngle !== null) {
    elbowAngle = rightAngle;
    activeSide = "right";
  }

  if (elbowAngle === null) {
    return {
      detected: false,
      elbowAngle: null,
      leftAngle,
      rightAngle,
      activeSide: null,
      inPosture: false,
      postureHint: "Bras non visibles — recule un peu la caméra",
    };
  }

  // Posture check: wrists should be below shoulders (or roughly floor level),
  // and user shouldn't be standing completely upright with arms raised.
  let inPosture = true;
  let postureHint = "Position validée";

  if (requirePosture) {
    const shoulders = [lShoulder, rShoulder].filter((p) => vis(p) > 0.3);
    const wrists = [lWrist, rWrist].filter((p) => vis(p) > 0.3);
    const hips = [lHip, rHip].filter((p) => vis(p) > 0.3);

    const avgShoulderY =
      shoulders.reduce((s, p) => s + p.y, 0) / Math.max(1, shoulders.length);
    const avgWristY =
      wrists.reduce((s, p) => s + p.y, 0) / Math.max(1, wrists.length);

    if (avgWristY < avgShoulderY - 0.04) {
      inPosture = false;
      postureHint = "Mets les mains au sol (poignets sous les épaules)";
    } else if (hips.length > 0 && shoulders.length > 0) {
      const avgHipY = hips.reduce((s, p) => s + p.y, 0) / hips.length;
      const avgShoulderX =
        shoulders.reduce((s, p) => s + p.x, 0) / shoulders.length;
      const avgHipX = hips.reduce((s, p) => s + p.x, 0) / hips.length;
      const torsoDy = avgHipY - avgShoulderY;
      const torsoDx = Math.abs(avgHipX - avgShoulderX);
      // Standing straight upright in side view has huge vertical torso drop and tiny dx
      if (torsoDy > 0.38 && torsoDx < 0.1) {
        inPosture = false;
        postureHint = "Mets-toi en position planche / pompe";
      }
    }
  }

  return {
    detected: true,
    elbowAngle,
    leftAngle,
    rightAngle,
    activeSide,
    inPosture,
    postureHint,
  };
}

/**
 * Biomechanical state machine enforcing <= 90° elbow flexion on every push-up.
 */
export class PushUpCounter {
  constructor(options = {}) {
    this.targetDepthAngle = options.targetDepthAngle ?? 90;
    this.upThreshold = options.upThreshold ?? 152;
    this.descentStartThreshold = options.descentStartThreshold ?? 136;
    this.smoothingAlpha = options.smoothingAlpha ?? 0.48;
    this.minRepDurationMs = options.minRepDurationMs ?? 350;
    this.maxReps = options.maxReps ?? null;

    this.reset();
  }

  setMaxReps(maxReps) {
    this.maxReps = maxReps === null || maxReps === undefined ? null : Math.max(0, Number(maxReps));
  }

  reset() {
    this.state = "UP"; // 'UP' | 'DESCENDING'
    this.smoothedAngle = null;
    this.minAngleInAttempt = 180;
    this.reached90 = false;
    this.attemptStartedAt = 0;

    this.validReps = 0;
    this.invalidReps = 0;
    this.bottomAngles = [];
    this.bestMinAngle = null;
    this.repLogs = [];
  }

  update(rawAngle, inPosture = true, timestampMs = Date.now()) {
    if (rawAngle === null || Number.isNaN(rawAngle)) {
      return { event: null, state: this.state, smoothedAngle: this.smoothedAngle };
    }

    if (this.smoothedAngle === null) {
      this.smoothedAngle = rawAngle;
    } else {
      this.smoothedAngle =
        this.smoothingAlpha * rawAngle +
        (1 - this.smoothingAlpha) * this.smoothedAngle;
    }

    const angle = this.smoothedAngle;
    let event = null;

    if (this.state === "UP") {
      if (inPosture && angle <= this.descentStartThreshold) {
        this.state = "DESCENDING";
        this.minAngleInAttempt = angle;
        this.reached90 = angle <= this.targetDepthAngle;
        this.attemptStartedAt = timestampMs;
        if (this.reached90) {
          event = { type: "depth_reached", angle };
        }
      }
    } else if (this.state === "DESCENDING") {
      if (angle < this.minAngleInAttempt) {
        this.minAngleInAttempt = angle;
      }
      if (!this.reached90 && angle <= this.targetDepthAngle) {
        this.reached90 = true;
        event = { type: "depth_reached", angle };
      }

      if (angle >= this.upThreshold) {
        const elapsed = timestampMs - this.attemptStartedAt;
        const minReached = this.minAngleInAttempt;
        const wasValid = this.reached90;

        this.state = "UP";
        this.minAngleInAttempt = 180;
        this.reached90 = false;

        if (elapsed >= this.minRepDurationMs) {
          if (wasValid) {
            if (this.maxReps !== null && this.validReps >= this.maxReps) {
              event = { type: "daily_limit_reached", maxReps: this.maxReps };
            } else {
              this.validReps += 1;
              this.bottomAngles.push(minReached);
              if (this.bestMinAngle === null || minReached < this.bestMinAngle) {
                this.bestMinAngle = minReached;
              }
              const log = {
                rep: this.validReps,
                minAngle: Number(minReached.toFixed(1)),
                timestamp: new Date().toISOString(),
              };
              this.repLogs.push(log);
              event = { type: "valid_rep", ...log };
            }
          } else {
            this.invalidReps += 1;
            event = {
              type: "invalid_rep",
              minAngle: Number(minReached.toFixed(1)),
              reason: `Coude à ${Math.round(minReached)}° (il faut ≤ ${this.targetDepthAngle}°)`,
            };
          }
        }
      }
    }

    return {
      event,
      state: this.state,
      smoothedAngle: angle,
      reached90: this.reached90,
      minAngleInAttempt: this.minAngleInAttempt,
    };
  }

  getAvgBottomAngle() {
    if (!this.bottomAngles.length) return null;
    const sum = this.bottomAngles.reduce((a, b) => a + b, 0);
    return Number((sum / this.bottomAngles.length).toFixed(1));
  }
}

const SKELETON_CONNECTIONS = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
];

export function drawPoseOverlay(ctx, width, height, landmarks, frameInfo, counterState) {
  ctx.clearRect(0, 0, width, height);
  if (!landmarks || !landmarks.length) return;

  const isDownGood = counterState?.reached90;
  const isPostureOk = frameInfo?.inPosture;
  const strokeColor = isDownGood
    ? "#10B981"
    : isPostureOk
    ? "#38BDF8"
    : "#F59E0B";

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Draw bones
  ctx.lineWidth = 4;
  ctx.strokeStyle = strokeColor;
  for (const [i, j] of SKELETON_CONNECTIONS) {
    const a = landmarks[i];
    const b = landmarks[j];
    if (!a || !b || vis(a) < 0.25 || vis(b) < 0.25) continue;
    ctx.beginPath();
    ctx.moveTo(a.x * width, a.y * height);
    ctx.lineTo(b.x * width, b.y * height);
    ctx.stroke();
  }

  // Draw joints
  const keyIndices = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
  for (const idx of keyIndices) {
    const p = landmarks[idx];
    if (!p || vis(p) < 0.25) continue;
    const isElbow = idx === 13 || idx === 14;
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, isElbow ? 7 : 5, 0, Math.PI * 2);
    ctx.fillStyle = isElbow ? (isDownGood ? "#10B981" : "#FFFFFF") : strokeColor;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#090D16";
    ctx.stroke();
  }

  // Label elbow angle on the active elbow
  if (frameInfo?.elbowAngle !== null) {
    const elbowIdx =
      frameInfo.activeSide === "right"
        ? 14
        : frameInfo.activeSide === "left"
        ? 13
        : vis(landmarks[13]) >= vis(landmarks[14])
        ? 13
        : 14;
    const elbow = landmarks[elbowIdx];
    if (elbow && vis(elbow) >= 0.3) {
      const label = `${Math.round(frameInfo.elbowAngle)}°`;
      const x = Math.min(width - 62, Math.max(12, elbow.x * width + 14));
      const y = Math.min(height - 16, Math.max(28, elbow.y * height - 10));

      ctx.fillStyle = "rgba(9, 13, 22, 0.85)";
      ctx.beginPath();
      ctx.roundRect(x - 6, y - 20, 56, 26, 8);
      ctx.fill();
      ctx.strokeStyle = isDownGood ? "#10B981" : "#38BDF8";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = isDownGood ? "#34D399" : "#F8FAFC";
      ctx.font = "700 14px system-ui, -apple-system, sans-serif";
      ctx.fillText(label, x + 4, y - 2);
    }
  }

  ctx.restore();
}

export class PoseDetectorService {
  constructor() {
    this.landmarker = null;
    this.loadingPromise = null;
  }

  async ensureLoaded(onStatus) {
    if (this.landmarker) return this.landmarker;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      onStatus?.("Chargement de l'IA de posture MediaPipe...");
      const visionPkg = await import(MEDIAPIPE_BUNDLE_URL);
      const { FilesetResolver, PoseLandmarker } = visionPkg;
      const vision = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM_DIR);

      try {
        this.landmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: POSE_MODEL_URL,
            delegate: "GPU",
          },
          runningMode: "VIDEO",
          numPoses: 1,
          minPoseDetectionConfidence: 0.5,
          minPosePresenceConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
      } catch {
        this.landmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: POSE_MODEL_URL,
            delegate: "CPU",
          },
          runningMode: "VIDEO",
          numPoses: 1,
        });
      }
      onStatus?.("IA prête (détection 90° active)");
      return this.landmarker;
    })().catch((err) => {
      this.loadingPromise = null;
      throw err;
    });

    return this.loadingPromise;
  }

  detectVideo(videoEl, timestampMs) {
    if (!this.landmarker || !videoEl || videoEl.readyState < 2) return null;
    return this.landmarker.detectForVideo(videoEl, timestampMs);
  }
}

export const poseDetector = new PoseDetectorService();
