export interface TraceEvent {
  t: number;
  type: "keydown" | "keyup" | "beforeinput" | "input" | "compositionstart" | "compositionupdate" | "compositionend" | "focus" | "blur";
  repeat?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  isTrusted?: boolean;
  bubbles?: boolean;
  composed?: boolean;
  cancelable?: boolean;
  which?: number;
  location?: number;
  selectionDirection?: "forward" | "backward" | "none";
  valueAtEvent?: string;
  key?: string;
  code?: string;
  keyCode?: number;
  isComposing?: boolean;
  data?: string | null;
  inputType?: string;
  valueAfter?: string;
  selectionStart?: number;
  selectionEnd?: number;
  [field: string]: unknown;
}

interface Metadata {
  capturedAt?: string;
  id: string;
  task: string;
  synthetic?: boolean;
  environment: {
    language: string;
    os: string;
    browser: string;
    ime: string;
    target?: string;
    device?: string;
    keyboard?: string;
    userAgent?: string;
  };
}

export type ImeTrace = Metadata & (
  | { schemaVersion: 1; events: (TraceEvent & { valueAtEvent?: never })[] }
  | { schemaVersion: 2; synthetic: boolean; events: (TraceEvent & { valueAtEvent: string; valueAfter?: never })[] }
);

export const TRACE_SCHEMA_VERSION: 2;
export function validateTrace(trace: unknown): string[];
export function replayTrace(trace: ImeTrace, element: HTMLInputElement | HTMLTextAreaElement, options?: { beforeEvent?: (record: TraceEvent) => void }): TraceEvent[];
