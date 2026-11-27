// Create-only provisioning: operator edits, deleted records and histories remain authoritative.
export async function ensureGuestAssistancePromptCatalog(firestore, templates, { now = Date.now() } = {}) {
  const collection = firestore.collection("configuracion_prompts_IA");
  const ids = Object.keys(templates);
  await Promise.all(ids.map(async (id) => {
    const ref = collection.doc(id);
    if ((await ref.get()).exists) return;
    try {
      await ref.create({ ...structuredClone(templates[id]), id,
        _studio: { createdAt: now, updatedAt: now, revision: 1, deleted: false }, _studioHistory: [],
      });
    } catch (error) {
      if (![6, "already-exists", "ALREADY_EXISTS"].includes(error?.code)) throw error;
    }
  }));
  return ids;
}
