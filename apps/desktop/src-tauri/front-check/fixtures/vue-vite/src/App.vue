<script setup>
import { ref, defineAsyncComponent } from "vue";

const tab = ref("board");
const newTaskOpen = ref(false);
const confirmOpen = ref(false);

const TasksView = defineAsyncComponent(() => import("./TasksView.vue"));
const ArchiveView = defineAsyncComponent(() => import("./ArchiveView.vue"));
const ProfileView = defineAsyncComponent(() => import("./ProfileView.vue"));
</script>

<template>
  <div>
    <nav role="tablist">
      <button role="tab" :aria-selected="tab === 'board'" @click="tab = 'board'">Tablica</button>
      <button role="tab" :aria-selected="tab === 'tasks'" @click="tab = 'tasks'">Zadania</button>
      <button role="tab" :aria-selected="tab === 'archive'" @click="tab = 'archive'">Archiwum</button>
      <button role="tab" :aria-selected="tab === 'profile'" @click="tab = 'profile'">Profil</button>
      <button type="button" @click="newTaskOpen = true">Nowe zadanie</button>
      <button type="button" @click="confirmOpen = true">Usuń wszystko</button>
    </nav>

    <main>
      <section v-if="tab === 'board'">
        <h1>Tablica Vue + Vite</h1>
        <p>Próbny projekt Vue 3 z 6 stanami i usterkami.</p>
        <div class="card">Aktywne sprinty: 2</div>
        <div class="card">Ukończone zadania: 14</div>
      </section>
      <TasksView v-else-if="tab === 'tasks'" />
      <ArchiveView v-else-if="tab === 'archive'" />
      <ProfileView v-else-if="tab === 'profile'" />
    </main>

    <div v-if="newTaskOpen" role="dialog" aria-modal="true" class="modal">
      <div class="modal-box">
        <h2>Nowe zadanie</h2>
        <input type="text" placeholder="Tytuł zadania" />
        <div style="margin-top: 10px">
          <button type="button" @click="newTaskOpen = false">Zamknij</button>
        </div>
      </div>
    </div>

    <div v-if="confirmOpen" role="dialog" aria-modal="true" class="modal">
      <div class="modal-box">
        <h2>Usuń wszystkie zadania?</h2>
        <button type="button" @click="fetch('/api/tasks', { method: 'DELETE' }); confirmOpen = false">Potwierdź</button>
        <button type="button" @click="confirmOpen = false">Anuluj</button>
      </div>
    </div>
  </div>
</template>
