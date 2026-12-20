import seal from "../assets/shittim-s/seal-navy.svg";
import { BookSignature } from "./Brand";
import { MemorialIcon } from "./MemorialIcon";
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
      <div className={styles.note}>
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
        <div className={styles.imprint}>
          <span>
            <MemorialIcon kind="lock" />
          </span>
        </div>
        {opened && <img className={styles.foil} alt="" src={seal} width="68" height="68" />}
      </div>
    </div>
  );
}
