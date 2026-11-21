import type { ConnectionState } from "../providers/types";

/** What the UI needs to know about the active provider. Contains no credentials. */
export interface ProviderView {
  providerId: string | null;
  providerName: string;
  model: string | null;
  connection: ConnectionState;
  /** One plain-language sentence about the connection state. */
  detail: string;
  /** Name of the env var holding the key, when relevant (never its value). */
  credentialEnv: string | null;
  supportsStreaming: boolean;
}

export const CONNECTION_LABEL: Record<ConnectionState, string> = {
  unconfigured: "Not configured",
  "missing-credentials": "API key missing",
  unverified: "Configured, not verified",
  connected: "Connected",
  failed: "Connection failed",
};
