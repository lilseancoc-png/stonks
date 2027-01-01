// Only concurrent readers share a fetch. Neither errors nor successful
// results survive settlement, so a later quote always goes upstream.
export function inFlight() {
  const running = new Map();
  return (key, read) => {
    if (!running.has(key)) {
      const work = Promise.resolve().then(read).finally(() => running.delete(key));
      running.set(key, work);
    }
    return running.get(key);
  };
}
