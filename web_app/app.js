import { FilesetResolver, FaceLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.8/+esm";

// ==========================================================================
// Constants & Config
// ==========================================================================
const LEFT_EYE_INDICES = [362, 385, 387, 263, 373, 380];
const RIGHT_EYE_INDICES = [33, 160, 158, 133, 153, 144];

// Settings & State variables
let earThreshold = 0.23;
let triggerDelay = 1.0; // in seconds
let alarmVolume = 0.8;
let alarmTone = 'siren';
let showMesh = true;

let webcamRunning = false;
let faceLandmarker = null;
let runningMode = "VIDEO";
let lastVideoTime = -1;
let framesBelowThreshold = 0;
let closedDurationStart = null;
let isAlarming = false;

// Audio Context for synthesizing warning sounds
let audioCtx = null;
let alarmIntervalId = null;
let activeOscillators = [];

// DOM Elements
const video = document.getElementById("webcam");
const canvas = document.getElementById("mesh-overlay");
const canvasCtx = canvas.getContext("2d");
const btnToggleCam = document.getElementById("btn-toggle-cam");
const btnToggleMesh = document.getElementById("btn-toggle-mesh");
const cameraPrompt = document.getElementById("camera-prompt");
const fpsDisplay = document.getElementById("fps-display");

const systemStatus = document.getElementById("system-status");
const statusCard = document.getElementById("status-card");
const earValueEl = document.getElementById("ear-value");
const earGauge = document.getElementById("ear-gauge");

const sliderThreshold = document.getElementById("threshold-ear");
const valThreshold = document.getElementById("val-threshold-ear");
const sliderDelay = document.getElementById("alarm-delay");
const valDelay = document.getElementById("val-alarm-delay");
const selectTone = document.getElementById("alarm-tone");
const sliderVolume = document.getElementById("alarm-volume");
const valVolume = document.getElementById("val-alarm-volume");
const btnTestAlarm = document.getElementById("btn-test-alarm");

// Real-time EAR chart settings
const chartCanvas = document.getElementById("ear-chart");
const chartCtx = chartCanvas.getContext("2d");
let earHistory = new Array(60).fill(0.25); // store last 60 EAR values

// FPS calculation
let fpsLastTime = performance.now();
let fpsFrames = 0;
let currentFps = 0;

// Initialize Settings UI values
sliderThreshold.addEventListener("input", (e) => {
  earThreshold = parseFloat(e.target.value);
  valThreshold.textContent = earThreshold.toFixed(2);
});

sliderDelay.addEventListener("input", (e) => {
  triggerDelay = parseFloat(e.target.value);
  valDelay.textContent = triggerDelay.toFixed(1) + "s";
});

selectTone.addEventListener("change", (e) => {
  alarmTone = e.target.value;
});

sliderVolume.addEventListener("input", (e) => {
  alarmVolume = parseInt(e.target.value) / 100;
  valVolume.textContent = e.target.value + "%";
});

btnToggleMesh.addEventListener("click", () => {
  showMesh = !showMesh;
  btnToggleMesh.textContent = showMesh ? "Hide Face Mesh" : "Show Face Mesh";
});

// Resize canvases appropriately
function resizeCanvas() {
  canvas.width = video.clientWidth;
  canvas.height = video.clientHeight;
}
window.addEventListener("resize", resizeCanvas);

// ==========================================================================
// Sound Alarm Synthesizer (Web Audio API)
// ==========================================================================
function initAudio() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
}

function startAlarmSound() {
  initAudio();
  if (alarmIntervalId) return; // already playing

  const playTone = () => {
    // Volume Control Node
    const gainNode = audioCtx.createGain();
    gainNode.gain.setValueAtTime(alarmVolume, audioCtx.currentTime);
    gainNode.connect(audioCtx.destination);

    if (alarmTone === 'beep') {
      // High pitch warning beep
      const osc = audioCtx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(1500, audioCtx.currentTime);
      osc.connect(gainNode);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.35);
    } 
    else if (alarmTone === 'siren') {
      // Siren effect: pitch sweeps up and down
      const osc = audioCtx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(600, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1200, audioCtx.currentTime + 0.4);
      osc.frequency.exponentialRampToValueAtTime(600, audioCtx.currentTime + 0.8);
      osc.connect(gainNode);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.8);
    } 
    else if (alarmTone === 'radar') {
      // Pulsed radar alert sound
      const osc1 = audioCtx.createOscillator();
      const osc2 = audioCtx.createOscillator();
      osc1.type = 'sine';
      osc2.type = 'triangle';
      
      osc1.frequency.setValueAtTime(880, audioCtx.currentTime);
      osc2.frequency.setValueAtTime(440, audioCtx.currentTime);
      
      osc1.connect(gainNode);
      osc2.connect(gainNode);
      
      osc1.start();
      osc2.start();
      
      gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.5);
      osc1.stop(audioCtx.currentTime + 0.5);
      osc2.stop(audioCtx.currentTime + 0.5);
    }
  };

  playTone(); // Play first iteration
  
  // Set repeating interval based on chosen tone
  const intervalDuration = alarmTone === 'siren' ? 850 : 500;
  alarmIntervalId = setInterval(playTone, intervalDuration);
}

function stopAlarmSound() {
  if (alarmIntervalId) {
    clearInterval(alarmIntervalId);
    alarmIntervalId = null;
  }
}

// Test Alarm Button trigger
let testAlarmTimeout = null;
btnTestAlarm.addEventListener("click", () => {
  initAudio();
  btnTestAlarm.textContent = "Testing...";
  btnTestAlarm.disabled = true;
  
  startAlarmSound();
  
  testAlarmTimeout = setTimeout(() => {
    stopAlarmSound();
    btnTestAlarm.textContent = "Test Alarm Sound";
    btnTestAlarm.disabled = false;
  }, 2000);
});

// ==========================================================================
// Face Detection & EAR Logic
// ==========================================================================
async function initFaceLandmarker() {
  systemStatus.textContent = "Loading Model...";
  try {
    const vision = await createFilesetResolver();
    faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        delegate: "GPU"
      },
      outputFaceBlendshapes: false,
      runningMode: runningMode,
      numFaces: 1
    });
    systemStatus.textContent = "Ready";
    btnToggleCam.disabled = false;
  } catch (error) {
    console.error("Failed to load Face Landmarker Model:", error);
    systemStatus.textContent = "Load Error";
  }
}

// Helper: load fileset resolver from mediapipe vision SDK
async function createFilesetResolver() {
  return await FilesetResolver.forVisionTasks(
    "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.8/wasm"
  );
}

// Calculate Euclidean distance between two 3D landmarks
function euclideanDistance(p1, p2) {
  return Math.sqrt(
    Math.pow(p1.x - p2.x, 2) + 
    Math.pow(p1.y - p2.y, 2) + 
    Math.pow(p1.z - p2.z, 2)
  );
}

// Compute EAR for a single eye given its landmark coordinates
function computeEyeAspectRatio(landmarks, eyeIndices, width, height) {
  const pts = eyeIndices.map(idx => {
    const lm = landmarks[idx];
    return {
      x: lm.x * width,
      y: lm.y * height
    };
  });
  
  // pts mapping: 0=inner, 1=top-inner, 2=top-outer, 3=outer, 4=bottom-outer, 5=bottom-inner
  const p1 = pts[0];
  const p2 = pts[1];
  const p3 = pts[2];
  const p4 = pts[3];
  const p5 = pts[4];
  const p6 = pts[5];

  const vertical1 = Math.sqrt(Math.pow(p2.x - p6.x, 2) + Math.pow(p2.y - p6.y, 2));
  const vertical2 = Math.sqrt(Math.pow(p3.x - p5.x, 2) + Math.pow(p3.y - p5.y, 2));
  const horizontal = Math.sqrt(Math.pow(p1.x - p4.x, 2) + Math.pow(p1.y - p4.y, 2));

  if (horizontal === 0) return 0.0;
  return (vertical1 + vertical2) / (2.0 * horizontal);
}

// Start/Stop Camera Setup
btnToggleCam.addEventListener("click", () => {
  if (webcamRunning) {
    stopWebcam();
  } else {
    startWebcam();
  }
});

function startWebcam() {
  initAudio();
  
  const constraints = {
    video: { width: 640, height: 480 }
  };

  navigator.mediaDevices.getUserMedia(constraints)
    .then((stream) => {
      video.srcObject = stream;
      video.addEventListener("loadeddata", predictWebcam);
      webcamRunning = true;
      btnToggleCam.textContent = "Stop Tracking";
      btnToggleCam.classList.replace("btn-primary", "btn-secondary");
      btnToggleMesh.disabled = false;
      cameraPrompt.style.display = "none";
      
      statusCard.className = "card status-card status-monitoring";
      systemStatus.textContent = "Monitoring...";
      
      // Reset metrics
      framesBelowThreshold = 0;
      closedDurationStart = null;
      isAlarming = false;
    })
    .catch((err) => {
      console.error("Error accessing camera: ", err);
      alert("Could not access webcam. Please verify camera permissions.");
    });
}

function stopWebcam() {
  webcamRunning = false;
  stopAlarmSound();
  
  if (video.srcObject) {
    video.srcObject.getTracks().forEach(track => track.stop());
    video.srcObject = null;
  }
  
  btnToggleCam.textContent = "Start Tracking";
  btnToggleCam.classList.replace("btn-secondary", "btn-primary");
  btnToggleMesh.disabled = true;
  cameraPrompt.style.display = "flex";
  
  statusCard.className = "card status-card status-standby";
  systemStatus.textContent = "Stopped";
  earValueEl.textContent = "0.00";
  updateGauge(0);
  
  // Clear canvases
  canvasCtx.clearRect(0, 0, canvas.width, canvas.height);
  
  // Reset tracking stats
  framesBelowThreshold = 0;
  closedDurationStart = null;
  isAlarming = false;
}

// Core Loop
async function predictWebcam() {
  if (!webcamRunning) return;

  resizeCanvas();

  // Draw current frame or execute prediction if ready
  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    
    // Perform inference
    const startTimeMs = performance.now();
    const detections = faceLandmarker.detectForVideo(video, startTimeMs);
    
    canvasCtx.clearRect(0, 0, canvas.width, canvas.height);

    // Calculate FPS
    fpsFrames++;
    const now = performance.now();
    if (now >= fpsLastTime + 1000) {
      currentFps = Math.round((fpsFrames * 1000) / (now - fpsLastTime));
      fpsDisplay.textContent = `FPS: ${currentFps}`;
      fpsFrames = 0;
      fpsLastTime = now;
    }

    if (detections.faceLandmarks && detections.faceLandmarks.length > 0) {
      const landmarks = detections.faceLandmarks[0];

      // Draw mesh if setting is enabled
      if (showMesh) {
        drawFaceMeshOutline(landmarks);
      }

      // Compute Eye Aspect Ratio (EAR)
      const leftEar = computeEyeAspectRatio(landmarks, LEFT_EYE_INDICES, video.videoWidth, video.videoHeight);
      const rightEar = computeEyeAspectRatio(landmarks, RIGHT_EYE_INDICES, video.videoWidth, video.videoHeight);
      const avgEar = (leftEar + rightEar) / 2.0;

      // Update UI & Gauges
      earValueEl.textContent = avgEar.toFixed(2);
      updateGauge(avgEar);
      pushEarHistory(avgEar);

      // Analyze Drowsiness Condition
      if (avgEar < earThreshold) {
        if (!closedDurationStart) {
          closedDurationStart = performance.now();
        }
        
        const closedTimeSeconds = (performance.now() - closedDurationStart) / 1000;
        
        if (closedTimeSeconds >= triggerDelay) {
          // Trigger alarm
          if (!isAlarming) {
            isAlarming = true;
            startAlarmSound();
            statusCard.className = "card status-card status-drowsy";
            systemStatus.textContent = "DROWSY ALERT!";
          }
        } else {
          // Warning state (eyes closed but not yet reached duration threshold)
          if (!isAlarming) {
            systemStatus.textContent = `Eyes Closed (${closedTimeSeconds.toFixed(1)}s)`;
          }
        }
      } else {
        // Reset state
        closedDurationStart = null;
        if (isAlarming) {
          isAlarming = false;
          stopAlarmSound();
          statusCard.className = "card status-card status-monitoring";
        }
        systemStatus.textContent = "Active - Awake";
      }
    } else {
      // No face detected
      systemStatus.textContent = "No Face Detected";
      pushEarHistory(0.0);
    }
  }

  // Draw chart in all cases
  drawEarChart();

  // Loop request
  if (webcamRunning) {
    window.requestAnimationFrame(predictWebcam);
  }
}

// ==========================================================================
// UI & Canvas Rendering Helpers
// ==========================================================================

function updateGauge(ear) {
  // Map EAR range [0, 0.4] to stroke offset [251.2, 0]
  const maxEar = 0.4;
  const percentage = Math.min(Math.max(ear / maxEar, 0), 1);
  const strokeOffset = 251.2 - (percentage * 251.2);
  
  earGauge.style.strokeDashoffset = strokeOffset;
  
  // Dynamic Gauge colors based on status
  if (ear === 0) {
    earGauge.style.stroke = "var(--color-primary)";
  } else if (ear < earThreshold) {
    earGauge.style.stroke = "var(--color-danger)";
  } else {
    earGauge.style.stroke = "var(--color-success)";
  }
}

function pushEarHistory(val) {
  earHistory.shift();
  earHistory.push(val);
}

function drawEarChart() {
  const w = chartCanvas.width = chartCanvas.clientWidth;
  const h = chartCanvas.height = chartCanvas.clientHeight;
  
  chartCtx.clearRect(0, 0, w, h);
  
  // Draw threshold line
  const thresholdY = h - (earThreshold / 0.4) * h;
  chartCtx.strokeStyle = 'rgba(239, 68, 68, 0.6)';
  chartCtx.lineWidth = 1;
  chartCtx.setLineDash([4, 4]);
  chartCtx.beginPath();
  chartCtx.moveTo(0, thresholdY);
  chartCtx.lineTo(w, thresholdY);
  chartCtx.stroke();
  chartCtx.setLineDash([]); // reset

  // Draw EAR timeline path
  chartCtx.strokeStyle = 'hsl(265, 85%, 65%)';
  chartCtx.lineWidth = 2.5;
  chartCtx.beginPath();
  
  const step = w / (earHistory.length - 1);
  for (let i = 0; i < earHistory.length; i++) {
    const earVal = Math.min(earHistory[i], 0.4);
    const x = i * step;
    const y = h - (earVal / 0.4) * h;
    
    if (i === 0) {
      chartCtx.moveTo(x, y);
    } else {
      chartCtx.lineTo(x, y);
    }
  }
  chartCtx.stroke();

  // Create gradient fill below path
  chartCtx.fillStyle = 'rgba(139, 92, 246, 0.15)';
  chartCtx.lineTo(w, h);
  chartCtx.lineTo(0, h);
  chartCtx.closePath();
  chartCtx.fill();
}

function drawFaceMeshOutline(landmarks) {
  canvasCtx.strokeStyle = "rgba(168, 85, 247, 0.65)"; // glowing purple for face outline
  canvasCtx.lineWidth = 1;

  // Let's draw some primary facial landmarks for context
  // Left Eye contour
  drawContour(landmarks, LEFT_EYE_INDICES, true, "rgba(59, 130, 246, 0.85)"); // Blue
  // Right Eye contour
  drawContour(landmarks, RIGHT_EYE_INDICES, true, "rgba(59, 130, 246, 0.85)"); // Blue
  
  // Custom eye outlines & pupils (drawn as lines between indices)
  // Let's connect landmarks for the face outline (Face mesh indices subset)
  const faceOutlineIndices = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109
  ];
  drawContour(landmarks, faceOutlineIndices, true, "rgba(168, 85, 247, 0.4)");

  // Eyebrows
  const leftEyebrow = [70, 63, 105, 66, 107];
  const rightEyebrow = [300, 293, 334, 296, 336];
  drawContour(landmarks, leftEyebrow, false, "rgba(168, 85, 247, 0.6)");
  drawContour(landmarks, rightEyebrow, false, "rgba(168, 85, 247, 0.6)");

  // Lips
  const outerLips = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 308, 324, 318, 402, 317, 14, 87, 178, 95];
  drawContour(landmarks, outerLips, true, "rgba(236, 72, 153, 0.5)"); // Pink
}

function drawContour(landmarks, indices, closePath = false, color = "rgba(255,255,255,0.5)") {
  canvasCtx.strokeStyle = color;
  canvasCtx.lineWidth = 1.5;
  canvasCtx.beginPath();
  
  indices.forEach((idx, i) => {
    const lm = landmarks[idx];
    const x = lm.x * canvas.width;
    const y = lm.y * canvas.height;
    
    if (i === 0) {
      canvasCtx.moveTo(x, y);
    } else {
      canvasCtx.lineTo(x, y);
    }
  });

  if (closePath) {
    canvasCtx.closePath();
  }
  canvasCtx.stroke();
}

// Initialize on page load
window.addEventListener("load", initFaceLandmarker);
