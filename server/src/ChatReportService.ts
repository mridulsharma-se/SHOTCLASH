export type PlayerReport = {
  roomId: string; reporterSessionId: string; reportedSessionId: string; reportedName: string;
  channel: "global" | "team" | "party";
  reason: "harassment" | "hate_speech" | "spam" | "cheating" | "other";
  details: string; createdAt: number;
};

export class ChatReportService {
  private readonly reports: PlayerReport[] = [];
  constructor(
    private readonly sink: (report: PlayerReport) => void = (report) => {
      console.warn("[SHOTCLASH PLAYER REPORT]", JSON.stringify(report));
    },
    private readonly capacity = 500
  ) {}
  submit(report: PlayerReport): void {
    this.reports.push(report);
    while (this.reports.length > this.capacity) this.reports.shift();
    this.sink(report);
  }
  getRecent(limit = 100): PlayerReport[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 100;
    return safeLimit === 0 ? [] : this.reports.slice(-safeLimit);
  }
  clear(): void { this.reports.length = 0; }
}
export const playerReportService = new ChatReportService();
