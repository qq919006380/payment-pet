interface Playback {
  kind: 'payment' | 'preview';
  controller: AbortController;
}

/** Serializes payment effects. The connector retains payments whose offers expire while queued. */
export class CelebrationQueue<Payment> {
  private active?: Playback;
  private pendingPayment?: Payment;
  private pendingPreview = false;
  private readonly playPayment: (payment: Payment, signal: AbortSignal) => Promise<void>;
  private readonly playPreview: (signal: AbortSignal) => Promise<void>;

  constructor(
    playPayment: (payment: Payment, signal: AbortSignal) => Promise<void>,
    playPreview: (signal: AbortSignal) => Promise<void>,
  ) {
    this.playPayment = playPayment;
    this.playPreview = playPreview;
  }

  payment(message: Payment): void {
    // A new connector offer supersedes any expired offer for the same pending payments.
    this.pendingPayment = message;
    if (this.active?.kind === 'preview') this.active.controller.abort();
    this.runNext();
  }

  preview(): void {
    this.pendingPreview = true;
    if (this.active?.kind === 'preview') this.active.controller.abort();
    this.runNext();
  }

  cancel(): void {
    this.pendingPayment = undefined;
    this.pendingPreview = false;
    this.active?.controller.abort();
  }

  private runNext(): void {
    if (this.active) return;
    const payment = this.pendingPayment;
    if (payment === undefined && !this.pendingPreview) return;
    this.pendingPayment = undefined;
    if (payment === undefined) this.pendingPreview = false;

    const controller = new AbortController();
    this.active = { kind: payment === undefined ? 'preview' : 'payment', controller };
    void this.run(payment, controller.signal).catch(() => {});
  }

  private async run(payment: Payment | undefined, signal: AbortSignal): Promise<void> {
    try {
      if (payment === undefined) await this.playPreview(signal);
      else await this.playPayment(payment, signal);
    } finally {
      this.active = undefined;
      this.runNext();
    }
  }
}
