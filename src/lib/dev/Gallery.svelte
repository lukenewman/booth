<script lang="ts">
  /**
   * Every made-up state of a screen on one page, each drawn by the real components in its own frame
   * (BOO-214). For reviewing copy that only shows in some states: new wording is highlighted, and
   * notes on any wording sit in the margin. Each gallery keeps its own notes. Dev only.
   */
  import { onMount, tick } from 'svelte';
  import { highlights, reviewedKeys, type HighlightMode } from '$lib/dev/galleryText';
  import { CARD_TICKET, type CopyNote, type NoteMarker } from '$lib/dev/copyNotes';

  let { gallery, title, intro, states, frameSrc }: {
    /** Which gallery's notes these are ("settings"). */
    gallery: string;
    title: string;
    intro: string;
    states: { id: string; title: string; shows: string }[];
    frameSrc: (id: string) => string;
  } = $props();

  let width = $state(1120);
  let heights = $state<Record<string, number>>({});
  let texts = $state<Record<string, string[]>>({});
  let mode = $state<HighlightMode>('first');
  let noteMode = $state(true);
  let preview = $state(false);
  let notes = $state<CopyNote[]>([]);
  let notesFile = $state('');
  /** The highest note number in the file, every gallery's counted. */
  let highest = 0;
  let loaded = $state(false);
  const frames = $state<Record<string, HTMLIFrameElement>>({});

  // A few frames at a time, top to bottom: each one loads the whole app, and all at once the browser
  // runs out of requests and leaves frames blank.
  const AT_ONCE = 3;
  const settled = $state<Record<string, boolean>>({});
  const started = $derived(AT_ONCE + states.filter((s) => settled[s.id]).length);
  /** One that never reports (its page broke) mustn't hold up the rest. */
  const onFrameLoad = (id: string, i: number) => { if (i < started) setTimeout(() => (settled[id] = true), 10_000); };

  const order = $derived(states.map((s) => s.id));
  const titleOf = $derived(Object.fromEntries(states.map((s) => [s.id, s.title])));
  // Wording whose note is applied has been reviewed, so it isn't marked as new.
  const reviewed = $derived(reviewedKeys(notes));
  const marked = $derived.by(() => {
    const all = highlights(order, texts, mode);
    return Object.fromEntries(order.map((id) => [id, (all[id] ?? []).filter((k) => !reviewed.has(k))]));
  });

  // A note lives in the margin of the first state that shows its wording; with none, its wording changed.
  const home = $derived.by(() => {
    const out: Record<string, string | null> = {};
    for (const note of notes) out[note.id] = order.find((id) => texts[id]?.includes(note.key)) ?? null;
    return out;
  });
  const allReported = $derived(order.every((id) => texts[id]));
  const orphans = $derived(allReported ? notes.filter((n) => home[n.id] === null) : []);
  // In the order they were made, matching their numbers: a card that moved while you typed in it would lose focus.
  const marginNotes = (id: string): CopyNote[] => notes.filter((n) => home[n.id] === id).sort((a, b) => a.n - b.n);
  const open = $derived(notes.filter((n) => !n.done).length);

  // Each frame gets its highlights, the markers for the notes whose wording it shows, and the preview.
  $effect(() => {
    const previewMap: Record<string, string> = {};
    if (preview) for (const n of notes) if (n.suggestion.trim()) previewMap[n.key] = n.suggestion.trim();
    for (const id of order) {
      const shown = new Set(texts[id] ?? []);
      const markers: NoteMarker[] = notes.filter((n) => shown.has(n.key)).map((n) => ({ key: n.key, n: n.n, done: n.done }));
      frames[id]?.contentWindow?.postMessage({ highlight: $state.snapshot(marked[id] ?? []), notes: markers, preview: previewMap, noteMode }, location.origin);
    }
  });

  const endpoint = $derived(`/dev/copy-notes?gallery=${encodeURIComponent(gallery)}`);
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saveError = $state<string | null>(null);
  function save() {
    if (!loaded) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        const res = await fetch(endpoint, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify($state.snapshot(notes)) });
        if (res.ok) highest = (await res.json()).highest;
        saveError = res.ok ? null : 'Notes didn’t save.';
      } catch {
        saveError = 'Notes didn’t save.';
      }
    }, 400);
  }

  async function addNote(stateId: string, at: { key: string; text: string; card: string }) {
    let note = notes.find((n) => n.key === at.key && !n.done);
    if (!note) {
      note = {
        id: crypto.randomUUID(),
        n: Math.max(highest, ...notes.map((x) => x.n)) + 1,
        key: at.key,
        text: at.text,
        card: at.card,
        gallery,
        state: stateId,
        suggestion: '',
        comment: '',
        done: false,
        createdAt: new Date().toISOString(),
      };
      notes.push(note);
    }
    await tick();
    const el = document.querySelector<HTMLTextAreaElement>(`[data-note="${note.id}"] textarea:not(.suggest)`);
    el?.focus();
    el?.closest('[data-note]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function remove(id: string) {
    notes = notes.filter((n) => n.id !== id);
    save();
  }

  /** A note left with nothing written is dropped when focus leaves it. */
  function onLeave(e: FocusEvent, note: CopyNote) {
    if ((e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) return;
    if (!note.suggestion.trim() && !note.comment.trim()) remove(note.id);
  }

  onMount(() => {
    void fetch(endpoint).then((r) => r.json()).then((d) => {
      notes = d.notes;
      notesFile = d.file;
      highest = d.highest;
      loaded = true;
    });
    const onMessage = (e: MessageEvent) => {
      const d = e.data;
      if (e.origin !== location.origin || !d?.galleryState) return;
      if (d.height !== undefined) heights[d.galleryState] = d.height;
      if (d.texts) { texts[d.galleryState] = d.texts; settled[d.galleryState] = true; }
      if (d.noteAt) void addNote(d.galleryState, d.noteAt);
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  });
</script>

<svelte:head><title>{title}</title></svelte:head>

{#snippet noteCard(note: CopyNote, showWhere: boolean)}
  <div class="note" class:done={note.done} data-note={note.id} onfocusout={(e) => onLeave(e, note)}>
    <div class="top">
      <span class="n">{note.n}</span>
      <span class="where">{note.card} · {CARD_TICKET[note.card] ?? 'BOO-205'}{showWhere ? ` · from ${titleOf[note.state] ?? note.state}` : ''}</span>
      <label class="tick" title="Ticked by whoever makes the edit in the code. Your notes save as you type."><input type="checkbox" bind:checked={note.done} onchange={save} /> applied</label>
      <button class="x" aria-label="Delete note {note.n}" onclick={() => remove(note.id)}>×</button>
    </div>
    <p class="orig">“{note.text}”</p>
    <textarea class="suggest" rows="2" placeholder="Suggested wording (optional)" bind:value={note.suggestion} oninput={save}></textarea>
    <textarea rows="2" placeholder="Note" bind:value={note.comment} oninput={save}></textarea>
  </div>
{/snippet}

<div class="gallery">
  <header>
    <h1>{title}</h1>
    <p>{intro}</p>
    <div class="bar">
      Width:
      <button class:on={width === 1120} onclick={() => (width = 1120)}>Laptop</button>
      <button class:on={width === 760} onclick={() => (width = 760)}>Narrow window</button>
    </div>
    <div class="bar">
      Highlight:
      <button class:on={mode === 'first'} onclick={() => (mode = 'first')} title="Each piece of wording is marked where it first appears, so reading top to bottom shows it once">First time it appears</button>
      <button class:on={mode === 'only'} onclick={() => (mode = 'only')} title="Wording no other state shows">Only in this state</button>
      <button class:on={mode === 'off'} onclick={() => (mode = 'off')}>Off</button>
      <small>Numbers, times and dates count as the same wording.</small>
    </div>
    <div class="bar">
      Notes:
      <button class:on={noteMode} onclick={() => (noteMode = !noteMode)} title="On: click any wording to note it. Off: clicks reach the page's buttons">Click wording to note it</button>
      <button class:on={preview} onclick={() => (preview = !preview)} title="Show suggested wording in place of the real wording">Preview suggestions</button>
      <small>
        {open} open, {notes.length - open} applied{#if notesFile} · saved to <code>{notesFile}</code>, outside the repo: delete it when the edits are in{/if}
        {#if saveError}<b class="err">{saveError}</b>{/if}
      </small>
    </div>
    <nav>
      {#each states as s (s.id)}<a href="#{s.id}">{s.title}{#if mode !== 'off' && texts[s.id]} <b>{marked[s.id]?.length ?? 0}</b>{/if}</a>{/each}
    </nav>
  </header>

  {#if orphans.length}
    <section class="orphans">
      <h2>Wording changed <span class="sub">These notes' wording no longer shows in any state: the edit is likely in. Tick them applied or delete them.</span></h2>
      <div class="orphan-list">{#each orphans as note (note.id)}{@render noteCard(note, true)}{/each}</div>
    </section>
  {/if}

  {#each states as s, i (s.id)}
    <section id={s.id}>
      <h2>{s.title}{#if mode !== 'off' && texts[s.id]} <span class="count">{marked[s.id]?.length ?? 0} highlighted</span>{/if}</h2>
      <p class="shows">{s.shows}</p>
      <div class="row">
        <iframe
          title={s.title}
          bind:this={frames[s.id]}
          src={i < started ? frameSrc(s.id) : undefined}
          onload={() => onFrameLoad(s.id, i)}
          style:width="{width}px"
          style:height="{heights[s.id] ?? 600}px"
        ></iframe>
        <aside class="margin">
          {#each marginNotes(s.id) as note (note.id)}{@render noteCard(note, false)}{/each}
        </aside>
      </div>
    </section>
  {/each}
</div>

<style>
  :global(html), :global(body) { height: auto; overflow: auto; }
  .gallery { padding: 28px 36px 80px; color: var(--text); }
  header { max-width: 1100px; margin-bottom: 24px; }
  h1 { font-size: 22px; margin: 0 0 8px; font-weight: 600; }
  header p { color: var(--text-subtle); font-size: 13px; line-height: 1.5; margin: 0 0 12px; }
  .bar { font-size: 12px; color: var(--text-subtle); margin-bottom: 10px; }
  .bar button { font: inherit; padding: 3px 10px; margin-left: 4px; border-radius: 6px; border: 1px solid var(--border, #444); background: none; color: inherit; cursor: pointer; }
  .bar button.on { background: var(--text); color: var(--bg, #000); }
  .bar small { margin-left: 8px; }
  .err { color: #f66; margin-left: 6px; }
  nav { display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 12px; }
  nav a { color: var(--text-subtle); }
  section { margin-top: 36px; padding-top: 20px; border-top: 1px solid var(--border, #333); }
  h2 { font-size: 15px; margin: 0 0 4px; font-weight: 600; }
  .sub { font-weight: 400; font-size: 12px; color: var(--text-subtle); margin-left: 8px; }
  .count, nav b { font-weight: 500; font-size: 11px; padding: 1px 6px; border-radius: 8px; background: rgba(255, 214, 0, 0.32); color: var(--text); }
  .count { margin-left: 6px; vertical-align: 2px; }
  .shows { color: var(--text-subtle); font-size: 13px; margin: 0 0 12px; }
  .row { display: flex; gap: 16px; align-items: flex-start; }
  iframe { display: block; flex: none; border: 1px solid var(--border, #333); border-radius: 10px; background: var(--bg, transparent); }
  .margin { width: 300px; flex: none; display: flex; flex-direction: column; gap: 10px; }
  .orphan-list { display: grid; grid-template-columns: repeat(auto-fill, 300px); gap: 10px; margin-top: 12px; }
  .note { border: 1px solid rgba(77, 163, 255, 0.5); border-radius: 8px; padding: 8px 10px; font-size: 12px; background: rgba(77, 163, 255, 0.06); }
  .note.done { border-color: rgba(102, 204, 102, 0.4); background: none; opacity: .7; }
  .top { display: flex; align-items: center; gap: 6px; }
  .n { min-width: 16px; height: 16px; padding: 0 4px; border-radius: 8px; background: #4da3ff; color: #000; font: 600 10px/16px system-ui; text-align: center; }
  .done .n { background: #6c6; }
  .where { flex: 1; color: var(--text-subtle); font-size: 11px; }
  .tick { font-size: 11px; color: var(--text-subtle); display: flex; align-items: center; gap: 3px; }
  .x { background: none; border: none; color: var(--text-subtle); font-size: 15px; line-height: 1; padding: 0 2px; }
  .orig { margin: 6px 0; color: var(--text-subtle); }
  .suggest, textarea { width: 100%; font: inherit; color: inherit; background: rgba(0, 0, 0, 0.25); border: 1px solid var(--border, #444); border-radius: 5px; padding: 4px 6px; margin-top: 4px; resize: vertical; }
</style>
