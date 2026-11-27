export function createSimulationRequestRunner() {
  const attempts = new Map();
  let disposed = false;

  async function run(visitKey, request, { retry = false } = {}) {
    const previous = attempts.get(visitKey);
    if (disposed || previous && !(retry && previous === "failed")) {
      return { status: "skipped" };
    }

    attempts.set(visitKey, "pending");
    try {
      const result = await request();
      if (disposed) return { status: "skipped" };
      attempts.set(visitKey, "completed");
      return { status: "completed", result };
    } catch (error) {
      if (disposed) return { status: "skipped" };
      attempts.set(visitKey, "failed");
      throw error;
    }
  }

  function dispose() {
    disposed = true;
    attempts.clear();
  }

  return { run, dispose };
}
