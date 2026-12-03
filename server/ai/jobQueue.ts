/** FIFO queue that lets at most `limit` AI jobs run at once. Others wait their turn; a full queue refuses instead of piling up. */
export class AiJobQueue {
  private running = 0;
  private waiting: Array<() => void> = [];
  peakRunning = 0;
  completed = 0;
  rejected = 0;
  constructor(private limit: number, private readonly maxWaiting = 20) {}
  setLimit(n: number): void { this.limit = Math.max(1, Math.floor(n)); this.drain(); }
  get state() { return { limit: this.limit, running: this.running, waiting: this.waiting.length, peakRunning: this.peakRunning, completed: this.completed, rejected: this.rejected }; }
  /** The slot is taken here, before the waiter resumes, so two waiters can never be released for one free slot. */
  private drain(): void { while (this.running < this.limit && this.waiting.length) { this.running++; this.peakRunning = Math.max(this.peakRunning, this.running); this.waiting.shift()!(); } }
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit || this.waiting.length) {
      if (this.waiting.length >= this.maxWaiting) { this.rejected++; throw new Error('طابور الذكاء الاصطناعي ممتلئ؛ حاول بعد قليل.'); }
      await new Promise<void>((res) => this.waiting.push(res)); // slot already counted by drain()
    } else { this.running++; this.peakRunning = Math.max(this.peakRunning, this.running); }
    try { return await job(); } finally { this.running--; this.completed++; this.drain(); }
  }
}
