/** JSON primitive accepted by v4 sidecar-owned opaque metadata (§1 unknown-key rule). */
export type JsonPrimitive = string | number | boolean | null

/** JSON value accepted by current-v4 opaque metadata (§1 unknown-key rule). */
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[]

/** JSON object accepted by current-v4 opaque metadata (§1 unknown-key rule). */
export interface JsonObject {
  [key: string]: JsonValue
}

/** Explicit query tuple used by all `/slimapi/**` v4 requests (§1). */
export type QueryEntry = readonly [name: string, value: string]
