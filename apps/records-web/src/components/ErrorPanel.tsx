import styles from "../styles/common.module.css";

export function ErrorPanel({
  title,
  message,
  requestId,
  onRetry,
  titleAs: Heading = "h1",
}: {
  readonly title: string;
  readonly titleAs?: "h1" | "h2" | "h3" | "h4";
  readonly message: string;
  readonly requestId?: string;
  readonly onRetry?: () => void;
}) {
  return (
    <section className={styles.messagePanel} role="alert">
      <span className={styles.errorRing} aria-hidden="true">
        !
      </span>
      <Heading tabIndex={-1}>{title}</Heading>
      <p>{message}</p>
      {requestId && <p className={styles.requestId}>照会ID: {requestId}</p>}
      {onRetry && (
        <button className={styles.primaryButton} type="button" onClick={onRetry}>
          もう一度試す
        </button>
      )}
    </section>
  );
}
