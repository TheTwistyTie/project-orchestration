import * as Schema from "effect/Schema";
export const manifestPath = ".t3/project.json";
const manifest = Schema.Struct({
  version: Schema.Literal(1),
  projectId: Schema.String.check(Schema.isUUID()),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  repositories: Schema.Array(
    Schema.String.check(
      Schema.isPattern(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*(\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*)*$/),
    ),
  ),
  preferences: Schema.optionalKey(
    Schema.Struct({ automaticSummary: Schema.optionalKey(Schema.Boolean) }),
  ),
});
export type ProjectManifest = typeof manifest.Type;
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(manifest), {
  onExcessProperty: "error",
});
export function parseManifest(contents: string) {
  try {
    return decode(contents);
  } catch {
    return null;
  }
}
