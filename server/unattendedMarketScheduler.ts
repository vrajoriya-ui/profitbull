import cron, { type ScheduledTask } from 'node-cron';
import { systemConfigVaultService } from './systemConfigVaultService';
import { angelAutoSessionManager } from './angelAutoSessionManager';
import { autonomousTradingDaemon } from './autonomousTradingDaemon';
import { foTradingEngine } from './foTradingEngine';
import { sensexOptionsEngine } from './sensexOptionsEngine';
import { highVolumeOptionsEngine } from './highVolumeOptionsEngine';
import { directionalMomentumEngine } from './directionalMomentumEngine';
import { precisionTradingEngine } from './precisionTradingEngine';
import type { UnattendedSchedulerStatus } from '../src/types/scanner';

function getIstClock(now = new Date()): {
  istDate: string;
  istTime: string;
  dayOfWeek: number;
  isWeekday: boolean;
  minutesOfDay: number;
  isNseSessionActive: boolean;
  isMcxSessionActive: boolean;
} {
  const ist = new Date(now.getTime() + 330 * 60 * 1000);
  const yyyy = ist.getUTCFullYear();
  const mm = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const min = String(ist.getUTCMinutes()).padStart(2, '0');
  const sec = String(ist.getUTCSeconds()).padStart(2, '0');
  const dayOfWeek = ist.getUTCDay();
  const isWeekday = dayOfWeek >= 1 && dayOfWeek <= 5;
  const minutesOfDay = ist.getUTCHours() * 60 + ist.getUTCMinutes();

  // NSE/BSE active trading scan window: 09:15–15:15 IST Mon–Fri
  const isNseSessionActive = isWeekday && minutesOfDay >= 9 * 60 + 15 && minutesOfDay < 15 * 60 + 15;
  // MCX active trading scan window: 09:00–23:15 IST Mon–Fri
  const isMcxSessionActive = isWeekday && minutesOfDay >= 9 * 60 && minutesOfDay < 23 * 60 + 15;

  return {
    istDate: `${yyyy}-${mm}-${dd}`,
    istTime: `${hh}:${min}:${sec} IST`,
    dayOfWeek,
    isWeekday,
    minutesOfDay,
    isNseSessionActive,
    isMcxSessionActive,
  };
}

class UnattendedMarketScheduler {
  private started = false;
  private cronTasks: ScheduledTask[] = [];
  private workerInterval: NodeJS.Timeout | null = null;
  private lastAutoLoginRunAt: string | null = null;
  private lastNseSquareOffAt: string | null = null;
  private lastMcxSquareOffAt: string | null = null;
  private lastScanTickAt: string | null = null;
  private totalBackgroundTicks = 0;
  private lastEventMessage: string | null = null;

  public start(): void {
    if (this.started) return;
    this.started = true;

    const tzOpts = { timezone: 'Asia/Kolkata' };

    // 1. 08:55 IST Mon–Fri: Automatic Angel One SmartAPI TOTP Login
    this.cronTasks.push(
      cron.schedule(
        '55 8 * * 1-5',
        async () => {
          this.lastAutoLoginRunAt = new Date().toISOString();
          const res = await angelAutoSessionManager
            .autoLoginFromVault('CRON_0855_IST')
            .catch((err: any) => ({
              success: false,
              message: String(err?.message || 'Auto-login error'),
            }));
          this.lastEventMessage = `[08:55 IST Auto-Login] ${res.message}`;
          console.log(`[UnattendedScheduler] ${this.lastEventMessage}`);
        },
        tzOpts
      )
    );

    // 2. 09:00 IST Mon–Fri: MCX Commodity Market Open — Start Unattended Scanning if auto_algo_enabled
    this.cronTasks.push(
      cron.schedule(
        '0 9 * * 1-5',
        async () => {
          if (!systemConfigVaultService.isAutoAlgoEnabled()) {
            this.lastEventMessage = '[09:00 IST MCX Open] Skipped (auto_algo_enabled = false).';
            return;
          }
          this.lastEventMessage = '[09:00 IST MCX Open] Unattended MCX strategy loop started.';
          await this.runUnattendedTick('MCX_OPEN_0900');
        },
        tzOpts
      )
    );

    // 3. 09:15 IST Mon–Fri: NSE/BSE Equity & F&O Market Open — Start Unattended Scanning if auto_algo_enabled
    this.cronTasks.push(
      cron.schedule(
        '15 9 * * 1-5',
        async () => {
          if (!systemConfigVaultService.isAutoAlgoEnabled()) {
            this.lastEventMessage = '[09:15 IST NSE Open] Skipped (auto_algo_enabled = false).';
            return;
          }
          this.lastEventMessage = '[09:15 IST NSE Open] Unattended NSE/BSE strategy loop started.';
          await this.runUnattendedTick('NSE_OPEN_0915');
        },
        tzOpts
      )
    );

    // 4. 15:15 IST Mon–Fri: Mandatory NSE/BSE Intraday Auto Square-Off (runs even when Admin is logged out)
    this.cronTasks.push(
      cron.schedule(
        '15 15 * * 1-5',
        async () => {
          await this.executeNseSquareOff('CRON_1515_IST_NSE_SQUAREOFF');
        },
        tzOpts
      )
    );

    // 5. 23:15 IST Mon–Fri: Mandatory MCX Commodity Intraday Auto Square-Off (runs even when Admin is logged out)
    this.cronTasks.push(
      cron.schedule(
        '15 23 * * 1-5',
        async () => {
          await this.executeMcxSquareOff('CRON_2315_IST_MCX_SQUAREOFF');
        },
        tzOpts
      )
    );

    // 6. Continuous Backend Worker Loop (every 15 seconds, decoupled from browser/admin login)
    this.workerInterval = setInterval(() => {
      this.runUnattendedTick('INTERVAL_WORKER').catch(() => {});
    }, 15_000);
    this.workerInterval.unref?.();

    this.lastEventMessage =
      'Unattended IST Scheduler started (08:55 Auto-Login · 09:00 MCX / 09:15 NSE · 15:15 NSE / 23:15 MCX Square-Off).';
    console.log(`[UnattendedScheduler] ${this.lastEventMessage}`);
  }

  public stop(): void {
    for (const task of this.cronTasks) {
      try {
        task.stop();
      } catch {
        // ignore
      }
    }
    this.cronTasks = [];
    if (this.workerInterval) {
      clearInterval(this.workerInterval);
      this.workerInterval = null;
    }
    this.started = false;
  }

  public async runUnattendedTick(triggerLabel = 'INTERVAL_WORKER'): Promise<void> {
    if (!systemConfigVaultService.isAutoAlgoEnabled()) return;

    const clock = getIstClock();
    if (!clock.isWeekday) return;
    if (!clock.isNseSessionActive && !clock.isMcxSessionActive) return;

    this.totalBackgroundTicks += 1;
    this.lastScanTickAt = new Date().toISOString();

    try {
      await autonomousTradingDaemon.runCycle('INTERNAL_TIMER');
      if (triggerLabel !== 'INTERVAL_WORKER') {
        this.lastEventMessage = `[${clock.istTime}] ${triggerLabel} tick completed.`;
      }
    } catch (err: any) {
      this.lastEventMessage = `[${clock.istTime}] Worker tick error: ${err?.message || 'unknown'}`;
    }
  }

  public async executeNseSquareOff(reason = 'CRON_1515_IST_NSE_SQUAREOFF'): Promise<void> {
    this.lastNseSquareOffAt = new Date().toISOString();
    const systemActor = {
      subscriberId: 'SYSTEM_SCHEDULER',
      email: 'system@profitbull.in',
      fullName: 'Unattended Market Scheduler',
      role: 'ADMIN' as const,
    };

    try {
      await foTradingEngine.runIntradayAndOvernightSweep().catch(() => {});
      await precisionTradingEngine.refreshAndMonitor(true).catch(() => {});
      await sensexOptionsEngine
        .squareOffOpenPositions(systemActor, 'ALL_SUBSCRIBERS', `Mandatory 15:15 IST Auto Square-Off (${reason})`)
        .catch(() => {});
      await highVolumeOptionsEngine.refreshAll({ forceRefresh: true }).catch(() => {});
      await directionalMomentumEngine.refreshAll(true).catch(() => {});
      this.lastEventMessage = `[15:15 IST] NSE/BSE intraday auto square-off sweep executed (${reason}).`;
      console.log(`[UnattendedScheduler] ${this.lastEventMessage}`);
    } catch (err: any) {
      this.lastEventMessage = `[15:15 IST] NSE square-off warning: ${err?.message || 'unknown'}`;
    }
  }

  public async executeMcxSquareOff(reason = 'CRON_2315_IST_MCX_SQUAREOFF'): Promise<void> {
    this.lastMcxSquareOffAt = new Date().toISOString();
    try {
      await foTradingEngine.runIntradayAndOvernightSweep().catch(() => {});
      this.lastEventMessage = `[23:15 IST] MCX commodity intraday auto square-off sweep executed (${reason}).`;
      console.log(`[UnattendedScheduler] ${this.lastEventMessage}`);
    } catch (err: any) {
      this.lastEventMessage = `[23:15 IST] MCX square-off warning: ${err?.message || 'unknown'}`;
    }
  }

  public getStatus(): UnattendedSchedulerStatus {
    const clock = getIstClock();
    return {
      running: this.started,
      autoAlgoEnabled: systemConfigVaultService.isAutoAlgoEnabled(),
      timezone: 'Asia/Kolkata',
      istTime: clock.istTime,
      istDate: clock.istDate,
      isWeekday: clock.isWeekday,
      isNseSessionActive: clock.isNseSessionActive,
      isMcxSessionActive: clock.isMcxSessionActive,
      schedules: {
        autoLoginIst: '08:55 IST (Mon–Fri)',
        mcxOpenIst: '09:00 IST (Mon–Fri)',
        nseOpenIst: '09:15 IST (Mon–Fri)',
        nseSquareOffIst: '15:15 IST (Mon–Fri)',
        mcxSquareOffIst: '23:15 IST (Mon–Fri)',
      },
      lastAutoLoginRunAt: this.lastAutoLoginRunAt,
      lastNseSquareOffAt: this.lastNseSquareOffAt,
      lastMcxSquareOffAt: this.lastMcxSquareOffAt,
      lastScanTickAt: this.lastScanTickAt,
      totalBackgroundTicks: this.totalBackgroundTicks,
      lastEventMessage: this.lastEventMessage,
    };
  }
}

export const unattendedMarketScheduler = new UnattendedMarketScheduler();
