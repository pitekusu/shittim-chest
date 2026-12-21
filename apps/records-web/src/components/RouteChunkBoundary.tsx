import {
  Component,
  createContext,
  lazy,
  Suspense,
  useContext,
  type ComponentType,
  type ErrorInfo,
  type PropsWithChildren,
} from "react";

import commonStyles from "../styles/common.module.css";
import routeStyles from "../styles/routeMotion.module.css";

const Preparing = createContext(false);

// Resolve the matching lazy import during the greeting, without mounting a second
// screen, running its effects or making any of its data requests.
export function lazyRoute<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>,
) {
  return lazy(async () => {
    const { default: Page } = await load();
    return {
      default: function PreparedRoute(props: Props) {
        return useContext(Preparing) ? null : <Page {...props} />;
      },
    };
  });
}

interface RouteChunkBoundaryState {
  readonly failed: boolean;
}

export class RouteChunkBoundary extends Component<
  PropsWithChildren<{
    readonly prepare?: boolean;
    readonly fallback?: React.ReactNode;
    readonly onError?: () => void;
  }>,
  RouteChunkBoundaryState
> {
  public override state: RouteChunkBoundaryState = { failed: false };

  public static getDerivedStateFromError(): RouteChunkBoundaryState {
    return { failed: true };
  }

  public override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // The route and exception may contain private content. Keep this boundary content-free.
    this.props.onError?.();
  }

  public override render(): React.ReactNode {
    if (this.props.prepare) {
      // The regular boundary handles failed imports once the greeting has ended.
      return this.state.failed ? null : (
        <Preparing value>
          <Suspense fallback={null}>{this.props.children}</Suspense>
        </Preparing>
      );
    }
    if (this.state.failed) {
      if (this.props.fallback !== undefined) return this.props.fallback;
      return (
        <section
          className={commonStyles.messagePanel}
          data-route-motion-ready=""
          data-route-motion-terminal=""
          role="alert"
        >
          <span className={commonStyles.errorRing} aria-hidden="true">
            !
          </span>
          <h1 tabIndex={-1}>画面を読み込めませんでした</h1>
          <p>通信状態を確認して、ページを再読み込みしてください。</p>
          <button
            className={commonStyles.primaryButton}
            type="button"
            onClick={() => window.location.reload()}
          >
            再読み込み
          </button>
        </section>
      );
    }

    return this.props.children;
  }
}

export function RouteLoadingFallback(): React.JSX.Element {
  return (
    <p className={routeStyles.routeLoading} aria-busy="true" aria-live="polite">
      画面を読み込んでいます。
    </p>
  );
}
