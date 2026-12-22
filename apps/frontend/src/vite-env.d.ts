/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the DevHive API, e.g. https://devhive-api-a1b2c3d4e5f6g7h8.eastasia-01.azurewebsites.net */
  readonly VITE_API_URL?: string;
  /** Optional WebSocket URL; derived from VITE_API_URL (https → wss) when unset. */
  readonly VITE_WS_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
