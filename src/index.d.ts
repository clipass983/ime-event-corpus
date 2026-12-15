export interface ImeGuardOptions {
  cooldownMs?: number;
  now?: () => number;
}

export interface SubmitOptions {
  allowShift?: boolean;
  requireCtrlOrMeta?: boolean;
}

export interface ImeGuard {
  readonly composing: boolean;
  handleEvent(event: Event): void;
  isImeKey(event: KeyboardEvent): boolean;
  shouldSubmitOnEnter(event: KeyboardEvent, options?: SubmitOptions): boolean;
}

export function isComposingEvent(event: KeyboardEvent): boolean;
export function createImeGuard(options?: ImeGuardOptions): ImeGuard;
export function attachEnterHandler(
  element: HTMLElement,
  onSubmit: (event: KeyboardEvent) => void,
  options?: ImeGuardOptions & SubmitOptions & { preventDefault?: boolean }
): () => void;
