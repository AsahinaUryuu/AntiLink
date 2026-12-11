import { Capacitor, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { RunFinishedEvent } from '../types';

interface BackgroundKeepAlivePlugin {
  syncRunningTasks(opts: { count: number }): Promise<{ active: boolean; count?: number; error?: string }>;
}

const BackgroundKeepAlive = registerPlugin<BackgroundKeepAlivePlugin>('BackgroundKeepAlive');

const STORAGE_NOTIF_ENABLED = 'antilink.notifications.enabled.v1';
const CHANNEL_ID = 'antilink_tasks';

let channelInitialized = false;
let notifIdCounter = 1000;

export function isNotificationsEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_NOTIF_ENABLED);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}

export function setNotificationsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_NOTIF_ENABLED, enabled ? '1' : '0');
  } catch {
    // ignore
  }
  if (!enabled) {
    void syncBackgroundKeepAlive(0);
  }
}

export async function initNotificationChannel(): Promise<void> {
  if (channelInitialized || !Capacitor.isNativePlatform()) return;
  channelInitialized = true;
  try {
    await LocalNotifications.createChannel({
      id: CHANNEL_ID,
      name: 'Antigravity 任务提醒',
      description: '电脑端任务完成或执行出错时的系统通知提醒',
      importance: 4, // HIGH: heads-up banner + sound + vibration
      visibility: 1, // PUBLIC on lockscreen
      vibration: true,
      lights: true,
    });
  } catch {
    // ignore on older Android or non-Android platforms
  }
}

export async function ensureNotificationPermission(): Promise<boolean> {
  if (Capacitor.isNativePlatform()) {
    try {
      await initNotificationChannel();
      const status = await LocalNotifications.checkPermissions();
      if (status.display === 'granted') return true;
      const requested = await LocalNotifications.requestPermissions();
      return requested.display === 'granted';
    } catch {
      return false;
    }
  }
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') return true;
    if (Notification.permission === 'denied') return false;
    try {
      const res = await Notification.requestPermission();
      return res === 'granted';
    } catch {
      return false;
    }
  }
  return false;
}

export async function syncBackgroundKeepAlive(runningCount: number): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  const effectiveCount = isNotificationsEnabled() ? Math.max(0, runningCount) : 0;
  try {
    await BackgroundKeepAlive.syncRunningTasks({ count: effectiveCount });
  } catch {
    // Safe fallback if native plugin unavailable
  }
}

function nextNotificationId(): number {
  notifIdCounter = (notifIdCounter + 1) % 2_000_000_000;
  return 1000 + notifIdCounter;
}

export async function notifyTaskFinished(evt: RunFinishedEvent): Promise<void> {
  if (!isNotificationsEnabled()) return;
  if (evt.status === 'aborted') return;

  const isError = evt.status === 'error';
  const titleText = `${isError ? '任务执行出错' : '任务已完成'} · ${evt.title || 'Antigravity'}`;
  const bodyText =
    evt.preview || (isError ? '请打开 AntiLink 查看报错详情' : '点击打开查看 Antigravity 回复');

  if (Capacitor.isNativePlatform()) {
    try {
      await initNotificationChannel();
      const perms = await LocalNotifications.checkPermissions();
      if (perms.display !== 'granted') return;

      await LocalNotifications.schedule({
        notifications: [
          {
            id: nextNotificationId(),
            channelId: CHANNEL_ID,
            title: titleText,
            body: bodyText,
            extra: {
              conversationId: evt.conversationId || '',
            },
            autoCancel: true,
          },
        ],
      });
    } catch {
      // ignore
    }
    return;
  }

  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(titleText, { body: bodyText });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {
      // ignore
    }
  }
}

export async function sendTestNotification(): Promise<boolean> {
  const granted = await ensureNotificationPermission();
  if (!granted) return false;
  await notifyTaskFinished({
    runId: 'test',
    conversationId: '',
    status: 'done',
    title: '通知测试成功',
    preview: '电脑端 Antigravity 任务完成或报错时，手机通知栏将第一时间提醒你',
  });
  return true;
}

export function listenNotificationTap(onOpenConversation: (conversationId: string) => void): () => void {
  if (!Capacitor.isNativePlatform()) return () => {};
  const handlePromise = LocalNotifications.addListener('localNotificationActionPerformed', (action) => {
    const cid = String(action.notification?.extra?.conversationId || '').trim();
    if (cid && !cid.startsWith('pending-')) {
      onOpenConversation(cid);
    }
  });
  return () => {
    void handlePromise.then((h) => h.remove()).catch(() => {});
  };
}
