import { Vector3 } from "three";

// In head bind coordinates (centimetres). The viewer projects the same
// ellipse as the actual ring to keep the soft glow on it at every angle.
export function haloShape(plana) {
  const A = (
    plana ? new Vector3(0.911, -0.408, 0.033) : new Vector3(0.954, -0.291, 0.048)
  ).normalize();
  const B = (
    plana ? new Vector3(-0.087, 0.174, -0.986) : new Vector3(-0.046, 0.278, -0.962)
  ).normalize();
  const N = A.clone().cross(B).normalize();
  B.copy(N).cross(A);
  return {
    A,
    B,
    center: plana ? new Vector3(6.85, 153.966, 0.953) : new Vector3(3.521, 154.748, 1.483),
    origin: plana ? new Vector3(6.71, 154.271, 0.974) : new Vector3(4.732, 154.992, 1.74),
    radius: plana ? 6.972 : 6.668,
  };
}
