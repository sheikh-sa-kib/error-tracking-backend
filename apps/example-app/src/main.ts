import { init, flush, captureException } from '@fingerprint/browser';

// T6.1: SDK Initialization
init({
  dsn: 'http://localhost:4200/ingest/fp_live_acmeweb_78f1a09b',
  release: 'web@1.4.2',
  environment: 'production',
  debug: true,
});

function updateStatus(msg: string): void {
  const el = document.getElementById('status-line');
  if (el) {
    el.innerHTML = `<span class="dot" style="background: #ffa502; box-shadow: 0 0 8px #ffa502;"></span> ${msg}`;
    setTimeout(() => {
      el.innerHTML = `<span class="dot"></span> SDK Active: listening for crashes`;
    }, 4000);
  }
}

// Button 1: Throw synchronous error
document.getElementById('btn-sync')?.addEventListener('click', () => {
  updateStatus('Triggered synchronous error');
  throw new Error('Uncaught exception in payment checkout pipeline');
});

// Button 2: Unhandled Promise Rejection
document.getElementById('btn-promise')?.addEventListener('click', () => {
  updateStatus('Triggered unhandled rejection');
  void Promise.reject(new Error('Async fetch failed: 504 Gateway Timeout'));
});

// Button 3: Throw inside setTimeout
document.getElementById('btn-timeout')?.addEventListener('click', () => {
  updateStatus('Triggered setTimeout error');
  setTimeout(() => {
    throw new Error('Timer expired: worker failed to acknowledge event');
  }, 50);
});

// Button 4: Throw in event handler (TypeError)
document.getElementById('btn-handler')?.addEventListener('click', () => {
  updateStatus('Triggered TypeError in event handler');
  const session: any = undefined;
  // This will throw TypeError: Cannot read properties of undefined
  session.user.profile.load();
});

// Button 5: Throw 10,000 times in a loop (T6.5 Proof)
document.getElementById('btn-loop')?.addEventListener('click', () => {
  updateStatus('Running 10,000 error loop...');
  const startTime = performance.now();
  for (let i = 0; i < 10000; i++) {
    try {
      throw new Error('Connection timeout in tight loop');
    } catch (e) {
      captureException(e);
    }
  }
  const duration = (performance.now() - startTime).toFixed(1);
  updateStatus(`Completed 10,000 loop in ${duration}ms (1 batched event with repeat_count=10000)`);
  void flush();
});

// Manual flush button
document.getElementById('btn-flush')?.addEventListener('click', () => {
  void flush();
  updateStatus('Flushed SDK queue');
});
