"""
Real-Time Drowsy Driving Detection
----------------------------------
Tested and compatible with:
    Python 3.11.9
    mediapipe 0.10.14
    opencv-python 4.9.0.80
    numpy 1.26.4

Detects drowsiness using the Eye Aspect Ratio (EAR) computed from
MediaPipe FaceMesh landmarks. If the eyes stay closed (EAR below a
threshold) for a number of consecutive frames, an alarm sound plays
and a warning is shown on screen.

Run:
    python DrowsinessDetector.py
"""

import sys
import time
import threading
import tkinter as tk
from tkinter import messagebox

import cv2
import numpy as np
import mediapipe as mp

# winsound is Windows-only and built into the standard library,
# so no extra audio file / package is required for the alarm.
try:
    import winsound
    HAS_WINSOUND = True
except ImportError:
    HAS_WINSOUND = False


# ----------------------------------------------------------------------
# Landmark indices (MediaPipe FaceMesh - 468 point model)
# ----------------------------------------------------------------------
LEFT_EYE = [362, 385, 387, 263, 373, 380]
RIGHT_EYE = [33, 160, 158, 133, 153, 144]

# ----------------------------------------------------------------------
# Tunable parameters
# ----------------------------------------------------------------------
EAR_THRESHOLD = 0.23        # below this = eyes considered "closed"
CONSEC_FRAMES = 20          # how many consecutive closed-eye frames trigger alarm
CAMERA_INDEX = 0


def euclidean_dist(p1, p2):
    return np.linalg.norm(np.array(p1) - np.array(p2))


def eye_aspect_ratio(landmarks, eye_indices, frame_w, frame_h):
    """Compute EAR for a single eye given 6 landmark indices."""
    pts = []
    for idx in eye_indices:
        lm = landmarks[idx]
        pts.append((lm.x * frame_w, lm.y * frame_h))

    p1, p2, p3, p4, p5, p6 = pts
    vertical_1 = euclidean_dist(p2, p6)
    vertical_2 = euclidean_dist(p3, p5)
    horizontal = euclidean_dist(p1, p4)

    if horizontal == 0:
        return 0.0
    return (vertical_1 + vertical_2) / (2.0 * horizontal)


class DrowsinessDetector:
    def __init__(self):
        # ---- MediaPipe FaceMesh setup ----
        self.mp_face_mesh = mp.solutions.face_mesh
        self.face_mesh = self.mp_face_mesh.FaceMesh(
            max_num_faces=1,
            refine_landmarks=True,
            min_detection_confidence=0.5,
            min_tracking_confidence=0.5,
        )
        self.mp_drawing = mp.solutions.drawing_utils
        self.mp_drawing_styles = mp.solutions.drawing_styles

        # ---- State ----
        self.counter = 0
        self.alarm_on = False
        self.running = False
        self.cap = None

        # ---- Tkinter window ----
        self.window = tk.Tk()
        self.window.title("Real-Time Drowsy Driving Detection")
        self.window.protocol("WM_DELETE_WINDOW", self.on_close)

        self.video_label = tk.Label(self.window)
        self.video_label.pack(padx=10, pady=10)

        self.status_var = tk.StringVar(value="Status: Stopped")
        self.status_label = tk.Label(
            self.window, textvariable=self.status_var, font=("Segoe UI", 14, "bold")
        )
        self.status_label.pack(pady=(0, 10))

        btn_frame = tk.Frame(self.window)
        btn_frame.pack(pady=(0, 10))

        self.start_btn = tk.Button(
            btn_frame, text="Start", width=12, command=self.start
        )
        self.start_btn.grid(row=0, column=0, padx=5)

        self.stop_btn = tk.Button(
            btn_frame, text="Stop", width=12, command=self.stop, state=tk.DISABLED
        )
        self.stop_btn.grid(row=0, column=1, padx=5)

        self.window.mainloop()

    # ------------------------------------------------------------------
    def start(self):
        if self.running:
            return
        self.cap = cv2.VideoCapture(CAMERA_INDEX, cv2.CAP_DSHOW)
        if not self.cap.isOpened():
            messagebox.showerror("Camera Error", "Could not open the webcam.")
            return

        self.running = True
        self.counter = 0
        self.alarm_on = False
        self.status_var.set("Status: Monitoring...")
        self.start_btn.config(state=tk.DISABLED)
        self.stop_btn.config(state=tk.NORMAL)
        self.update_frame()

    def stop(self):
        self.running = False
        if self.cap is not None:
            self.cap.release()
            self.cap = None
        self.status_var.set("Status: Stopped")
        self.start_btn.config(state=tk.NORMAL)
        self.stop_btn.config(state=tk.DISABLED)

    def on_close(self):
        self.stop()
        self.window.destroy()

    # ------------------------------------------------------------------
    def sound_alarm(self):
        if not HAS_WINSOUND:
            print("\a")  # fallback beep on non-Windows systems
            return

        def beep_loop():
            while self.alarm_on:
                winsound.Beep(1500, 400)
                time.sleep(0.1)

        threading.Thread(target=beep_loop, daemon=True).start()

    # ------------------------------------------------------------------
    def update_frame(self):
        if not self.running or self.cap is None:
            return

        ret, frame = self.cap.read()
        if not ret:
            self.window.after(10, self.update_frame)
            return

        frame = cv2.flip(frame, 1)
        h, w = frame.shape[:2]
        rgb_frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        results = self.face_mesh.process(rgb_frame)

        if results.multi_face_landmarks:
            face_landmarks = results.multi_face_landmarks[0]

            self.mp_drawing.draw_landmarks(
                image=frame,
                landmark_list=face_landmarks,
                connections=self.mp_face_mesh.FACEMESH_CONTOURS,
                landmark_drawing_spec=None,
                connection_drawing_spec=self.mp_drawing_styles
                .get_default_face_mesh_contours_style(),
            )

            left_ear = eye_aspect_ratio(face_landmarks.landmark, LEFT_EYE, w, h)
            right_ear = eye_aspect_ratio(face_landmarks.landmark, RIGHT_EYE, w, h)
            ear = (left_ear + right_ear) / 2.0

            cv2.putText(
                frame, f"EAR: {ear:.2f}", (10, 30),
                cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 0), 2,
            )

            if ear < EAR_THRESHOLD:
                self.counter += 1
                if self.counter >= CONSEC_FRAMES:
                    if not self.alarm_on:
                        self.alarm_on = True
                        self.sound_alarm()
                    cv2.putText(
                        frame, "DROWSINESS ALERT!", (10, 70),
                        cv2.FONT_HERSHEY_SIMPLEX, 1.0, (0, 0, 255), 3,
                    )
                    self.status_var.set("Status: DROWSY - Wake up!")
            else:
                self.counter = 0
                self.alarm_on = False
                self.status_var.set("Status: Monitoring... (Awake)")
        else:
            self.status_var.set("Status: No face detected")

        # ---- Convert frame for Tkinter display ----
        img_rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        img_rgb = cv2.resize(img_rgb, (640, 480))

        from PIL import Image, ImageTk
        img = Image.fromarray(img_rgb)
        imgtk = ImageTk.PhotoImage(image=img)
        self.video_label.imgtk = imgtk
        self.video_label.configure(image=imgtk)

        self.window.after(15, self.update_frame)


if __name__ == "__main__":
    try:
        window = DrowsinessDetector()
    except Exception as e:
        print(f"Fatal error: {e}")
        sys.exit(1)
