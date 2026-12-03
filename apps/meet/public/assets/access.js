// Who can join a meeting: the four choices a host has, in the words shown wherever a meeting is made,
// changed or joined. The rule itself is on the server (packages/core/src/meetaccess.ts); this is only wording.
export const ACCESS = [
  { id: "open", label: "Open", line: "Anyone signed in to Meet by Kayak can join. People with the guest link follow the waiting-room setting." },
  { id: "org", label: "Organisation", line: "Everyone in your organisation can join. Guests with a link wait until the host lets them in." },
  { id: "private", label: "Private", line: "Only you and the people you invite can join. Guests with a link wait until the host lets them in." },
  { id: "confidential", label: "Highly confidential", line: "Only the people you invite, each signed in to their own account. No guest link, no casting to a screen, and no recording, captions, transcript or minutes." },
];
export const accessLabel = (id) => (ACCESS.find((a) => a.id === id) || ACCESS[2]).label;
export const accessLine = (id) => (ACCESS.find((a) => a.id === id) || ACCESS[2]).line;
/** The choice as a list of radio buttons with one line of explanation each. `only` limits the choices offered. */
export const accessField = (name, chosen, only = null) => `<fieldset class="fld acc" style="border:0;padding:0;margin:0"><legend style="font-weight:600;padding:0;margin-bottom:6px">Who can join</legend>${ACCESS.filter((a) => !only || only.includes(a.id)).map((a) =>
  `<label style="display:flex;gap:8px;align-items:flex-start;margin:0 0 6px;font-weight:400"><input type="radio" name="${name}" value="${a.id}" ${a.id === chosen ? "checked" : ""} style="margin-top:3px;width:auto"><span><b>${a.label}</b><br><small>${a.line}</small></span></label>`).join("")}</fieldset>`;
