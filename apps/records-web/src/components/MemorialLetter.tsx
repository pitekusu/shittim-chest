import seal from "../assets/memorial-wax.webp";
import lock from "../assets/memorial-lock.webp";
import { BookSignature } from "./Brand";
import styles from "../styles/memorialEntry.module.css";

// 封を解いても印は底の折り返しに残す。状態はダイアログの文面で伝える。
export function MemorialLetter({ opened = false }: { readonly opened?: boolean }) {
  return (
    <div aria-hidden="true" className={styles.envelope} data-open={opened || undefined}>
      <div className={styles.pocketBack} />
      <div className={styles.fold}>
        <div className={styles.flap}>
          <svg viewBox="0 0 600 350" preserveAspectRatio="none">
            <path
              d="M22 2 285 185Q300 195 315 185L578 2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.35"
            />
          </svg>
        </div>
        <div className={styles.lining} />
      </div>
      <div className={styles.note} data-memorial-note="">
        {opened && (
          <div className={styles.ink}>
            <BookSignature />
          </div>
        )}
        <div className={styles.headRule}>
          <i />
          <i />
          <i />
        </div>
        <div className={styles.ruled} />
      </div>
      <div className={styles.pocketFront}>
        <div className={styles.sides} />
        <div className={styles.lower}>
          <div className={styles.bottom} />
        </div>
      </div>
      <div className={styles.stamp}>
        <img className={styles.lock} alt="" src={lock} width="288" height="288" />
        {opened && <img className={styles.seal} alt="" src={seal} width="288" height="288" />}
      </div>
    </div>
  );
}
