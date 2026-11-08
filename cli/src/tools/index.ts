/**
 * EXTENSION POINT (later phases). Nothing here is implemented in Phase 1.
 *
 * Tools (file edit, shell execution, ...) will be registered here and gated by
 * the `approvalMode` setting. Phase 1 deliberately executes no shell commands.
 */
export interface ToolDescriptor {
  name: string;
  description: string;
  /** Whether the tool changes anything outside the process. Drives approval prompts. */
  mutating: boolean;
}

export {};
