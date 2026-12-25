// Loaded into every Node process of a coverage run (via NODE_OPTIONS=--import). The server has no
// signal handler, and a process killed by a signal never writes its V8 coverage, so flush it every
// second and once more on SIGTERM/SIGINT.
import v8 from 'node:v8';

const flush = () => {
  try {
    v8.takeCoverage();
  } catch {
    // Not started with NODE_V8_COVERAGE: nothing to flush.
  }
};
setInterval(flush, 1000).unref();
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    flush();
    process.exit(0);
  });
}
