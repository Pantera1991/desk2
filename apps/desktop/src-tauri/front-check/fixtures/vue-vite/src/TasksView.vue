<script setup>
import { ref, onMounted } from "vue";
const items = ref([]);
const err = ref("");

onMounted(async () => {
  try {
    const r = await fetch("/api/tasks");
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    items.value = data.items || [];
  } catch (e) {
    err.value = String(e.message || e);
  }
});
</script>

<template>
  <section>
    <h1>Lista zadań</h1>
    <p v-if="err" role="alert">Błąd API: {{ err }}</p>
    <p v-else-if="!items.length">Brak zadań.</p>
    <ul v-else style="list-style: none; padding: 0">
      <li v-for="t in items" :key="t.id" class="card">{{ t.title }}</li>
    </ul>
  </section>
</template>
