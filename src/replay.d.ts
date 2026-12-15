export interface TraceEvent {
  t: number;
  type: string;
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

export interface ImeTrace {
  schemaVersion: 1;
  id: string;
  task: string;
  synthetic?: boolean;
  environment: {
    language: string;
    os: string;
    browser: string;
    ime: string;
    device?: string;
    keyboard?: string;
    userAgent?: string;
  };
  events: TraceEvent[];
}

export const TRACE_SCHEMA_VERSION: 1;
export function validateTrace(trace: unknown): string[];
export function replayTrace(trace: ImeTrace, element: HTMLElement): TraceEvent[];
