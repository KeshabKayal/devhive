/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the DevHive API, e.g. https://devhive-api.onrender.com */
  readonly VITE_API_URL?: string;
  /** Optional WebSocket URL; derived from VITE_API_URL (https → wss) when unset. */
  readonly VITE_WS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
