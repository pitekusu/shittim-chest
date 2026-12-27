import { Vector3 } from "three";

// In head bind coordinates (centimetres). The viewer projects the same
// ellipse as the actual ring to keep the soft glow on it at every angle.
const A = new Vector3(0.954, -0.291, 0.048).normalize();
const B = new Vector3(-0.046, 0.278, -0.962).normalize();
const N = A.clone().cross(B).normalize();
B.copy(N).cross(A);
export const haloShape = {
  A,
  B,
  N,
  center: new Vector3(3.521, 154.748, 1.483),
  origin: new Vector3(4.732, 154.992, 1.74),
  radius: 6.668,
};
