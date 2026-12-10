interface SystemVersion {
  name: string;
  version: string;
  updatedAt: string | null;
}

export interface SystemComponent extends SystemVersion {
  primaryLabel?: string;
  modelKind?: "debate" | "image";
  supplement?: SystemVersion;
}

export interface SystemInfo {
  components: SystemComponent[];
  repositoryUrl: string;
  sourceSha: string | null;
  buildRunId: string | null;
}

declare const __SYSTEM_INFO__: SystemInfo;
export const systemInfo = __SYSTEM_INFO__;
