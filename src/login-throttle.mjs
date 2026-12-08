// 登录限流（I-37）：按「账号+来源」记连续失败，达阈值锁定一段时间。
// 状态只存内存：进程重启即清零，对本系统的单机部署可接受；阈值在 config.mjs 的 LOGIN_THROTTLE。
export function createLoginThrottle({ maxFailures, windowMs, lockMs }, now = () => Date.now()) {
  const entries = new Map();
  const entryFor = (key) => {
    let e = entries.get(key);
    if (!e) { e = { failures: [], lockedUntil: 0 }; entries.set(key, e); }
    return e;
  };
  return {
    check(key) {
      const e = entries.get(key);
      if (!e) return { locked: false, retryAfterMs: 0 };
      const t = now();
      return e.lockedUntil > t
        ? { locked: true, retryAfterMs: e.lockedUntil - t }
        : { locked: false, retryAfterMs: 0 };
    },
    recordFailure(key) {
      const e = entryFor(key);
      const t = now();
      e.failures = e.failures.filter((ts) => t - ts < windowMs);
      e.failures.push(t);
      if (e.failures.length >= maxFailures) {
        e.lockedUntil = t + lockMs;
        e.failures = [];
      }
    },
    recordSuccess(key) {
      entries.delete(key);
    },
  };
}
