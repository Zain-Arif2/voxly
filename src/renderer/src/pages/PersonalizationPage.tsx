import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useLocation } from "react-router-dom";
import { ArrowRight, BookText, Check, Plus, Sparkles, Trash2, Type, UsersRound, X } from "lucide-react";
import { useApp } from "../state/AppContext";
import { useToast } from "../components/ToastProvider";
import { emitGuideSignal, useGuideHighlight } from "../guides/GuideProgressContext";
import { SkeletonList } from "../components/Skeletons";
import { mapErrorToToastMessage } from "../../../shared/toastErrors";
import type { Contact } from "../../../shared/contracts";

type PersonalizationTab = "instructions" | "styles" | "snippets" | "dictionary" | "contacts";

const tabs: { id: PersonalizationTab; label: string; icon: typeof Sparkles }[] = [
  { id: "instructions", label: "Custom instructions", icon: Sparkles },
  { id: "styles", label: "Writing styles", icon: Type },
  { id: "snippets", label: "Snippets", icon: BookText },
  { id: "dictionary", label: "Dictionary", icon: Check },
  { id: "contacts", label: "Contacts", icon: UsersRound },
];

export function PersonalizationPage() {
  const { state, updatePreferences } = useApp();
  const toast = useToast();
  const location = useLocation();
  const [tab, setTab] = useState<PersonalizationTab>(() => {
    const routeTab = (location.state as { guideTab?: string } | null)?.guideTab;
    return routeTab === "styles" || routeTab === "snippets" || routeTab === "dictionary" || routeTab === "contacts"
      ? routeTab
      : "instructions";
  });
  const contactsFormHighlight = useGuideHighlight<HTMLFormElement>("contacts-form");
  const panelHighlight = useGuideHighlight<HTMLElement>("personalization-panel");
  useEffect(() => {
    const routeTab = (location.state as { guideTab?: string } | null)?.guideTab;
    if (
      routeTab === "instructions" ||
      routeTab === "styles" ||
      routeTab === "snippets" ||
      routeTab === "dictionary" ||
      routeTab === "contacts"
    ) {
      setTab(routeTab);
    }
  }, [location.state]);
  const [draftInstruction, setDraftInstruction] = useState(state.preferences.customInstructions);
  const [styleInput, setStyleInput] = useState("");
  const [wordInput, setWordInput] = useState("");
  const [snippetLabel, setSnippetLabel] = useState("");
  const [snippetContent, setSnippetContent] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactAliases, setContactAliases] = useState("");
  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [contactBusy, setContactBusy] = useState(false);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactsError, setContactsError] = useState<string | null>(null);

  const loadContacts = useCallback(async () => {
    setContactsLoading(true);
    setContactsError(null);
    try {
      setContacts(await window.voxly.listContacts());
    } catch (cause) {
      console.error("Could not load contacts.", cause);
      const msg = mapErrorToToastMessage(cause, "Contacts could not be loaded.");
      setContactsError(msg);
      toast.error(msg);
    } finally {
      setContactsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (tab !== "contacts") return;
    void loadContacts();
  }, [loadContacts, tab]);

  function saveInstructions(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updatePreferences({ customInstructions: draftInstruction.trim() });
    setSaved(true);
    toast.success("Settings saved");
    window.setTimeout(() => setSaved(false), 1800);
  }

  function addStyle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const style = styleInput.trim();
    if (!style || state.preferences.writingStyles.includes(style)) return;
    updatePreferences({ writingStyles: [...state.preferences.writingStyles, style] });
    setStyleInput("");
    toast.success("Settings saved");
  }

  function addWord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const word = wordInput.trim();
    if (!word) return;
    if (state.preferences.dictionary.some((existing) => existing.toLowerCase() === word.toLowerCase())) {
      setError("That word is already in your dictionary.");
      return;
    }
    updatePreferences({ dictionary: [...state.preferences.dictionary, word] });
    setWordInput("");
    setError(null);
    toast.success("Settings saved");
  }

  function addSnippet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!snippetLabel.trim() || !snippetContent.trim()) {
      setError("Add both a shortcut name and the text it should expand to.");
      return;
    }
    updatePreferences({
      snippets: [
        ...state.preferences.snippets,
        { id: crypto.randomUUID(), label: snippetLabel.trim(), content: snippetContent.trim() },
      ],
    });
    setSnippetLabel("");
    setSnippetContent("");
    setError(null);
    toast.success("Settings saved");
  }

  async function saveContact(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = contactName.trim();
    const email = contactEmail.trim();
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Add a contact name and a valid email address.");
      return;
    }
    setContactBusy(true);
    setError(null);
    try {
      const wasEditing = Boolean(editingContactId);
      const saved = await window.voxly.saveContact({
        id: editingContactId ?? crypto.randomUUID(),
        displayName: name,
        email,
        aliases: contactAliases.split(",").map((alias) => alias.trim()).filter(Boolean),
      });
      setContacts(saved);
      setContactName("");
      setContactEmail("");
      setContactAliases("");
      setEditingContactId(null);
      toast.success(wasEditing ? "Contact updated" : "Contact added");
      emitGuideSignal({ type: "contact-saved" });
      emitGuideSignal({ type: "contacts-changed", count: saved.length });
    } catch (cause) {
      console.error("Could not save contact.", cause);
      const message = cause instanceof Error && cause.message.includes("UNIQUE")
        ? "That email address is already saved as a contact."
        : "The contact could not be saved. Check the details and try again.";
      setError(message);
      toast.error(mapErrorToToastMessage(cause, "Could not save contact."));
    } finally {
      setContactBusy(false);
    }
  }

  async function removeContact(contactId: string) {
    setContactBusy(true);
    setError(null);
    try {
      const remaining = await window.voxly.deleteContact(contactId);
      setContacts(remaining);
      emitGuideSignal({ type: "contacts-changed", count: remaining.length });
      if (editingContactId === contactId) {
        setEditingContactId(null);
        setContactName("");
        setContactEmail("");
        setContactAliases("");
      }
      toast.info("Contact removed");
    } catch (cause) {
      console.error("Could not remove contact.", cause);
      toast.error(mapErrorToToastMessage(cause, "The contact could not be removed."));
    } finally {
      setContactBusy(false);
    }
  }

  const currentTab = tabs.find((item) => item.id === tab)!;
  const CurrentIcon = currentTab.icon;

  return (
    <div className="page-content personalization-page">
      <div className="page-intro"><div><span className="eyebrow">A WORKSPACE THAT SOUNDS LIKE YOU</span><h1>Personalization</h1><p>Give your words a little more of your own character.</p></div><span className="personalization-mark"><Sparkles size={20} /></span></div>
      <div className="personalization-layout">
        <nav className="personalization-nav" aria-label="Personalization sections">{tabs.map(({ id, label, icon: Icon }) => <button key={id} type="button" aria-pressed={tab === id} className={tab === id ? "selected" : ""} onClick={() => { setTab(id); setError(null); }}><Icon size={16} />{label}<ArrowRight size={14} /></button>)}</nav>
        <section ref={panelHighlight.ref} className={`personalization-panel card${panelHighlight.className ? ` ${panelHighlight.className}` : ""}`}>
          <div className="personalization-panel-head"><span className="personalization-tab-icon"><CurrentIcon size={18} /></span><span className="eyebrow">YOUR PREFERENCES</span><h2 id="personalization-panel-title">{currentTab.label}</h2></div>
          {tab === "instructions" && <form onSubmit={saveInstructions} className="personalization-form"><label htmlFor="custom-instructions">What should Voxly keep in mind?</label><p>Saved instructions shape Groq voice processing, assistant replies, and meeting summaries. They stay in your local workspace.</p><textarea id="custom-instructions" rows={8} value={draftInstruction} onChange={(event) => setDraftInstruction(event.target.value)} placeholder="For example: keep my writing warm and direct. Prefer short paragraphs and explain technical terms…" /><div className="personalization-form-footer"><span>{draftInstruction.length} characters</span><button className="button button-primary button-small" type="submit">{saved ? <Check size={14} /> : null}{saved ? "Saved" : "Save instructions"}</button></div></form>}
          {tab === "styles" && <div className="preference-content"><p>Choose the qualities you want to bring to writing suggestions.</p><form className="inline-add-form" onSubmit={addStyle}><input value={styleInput} onChange={(event) => setStyleInput(event.target.value)} placeholder="Add a style, e.g. Warm and direct" /><button className="button button-primary button-small"><Plus size={14} /> Add</button></form><div className="style-chip-list">{state.preferences.writingStyles.map((style) => <span className="style-chip" key={style}>{style}<button onClick={() => { updatePreferences({ writingStyles: state.preferences.writingStyles.filter((item) => item !== style) }); toast.success("Settings saved"); }} aria-label={`Remove ${style}`}><X size={13} /></button></span>)}</div>{state.preferences.writingStyles.length === 0 && <div className="empty-inline">No style preferences yet. Add one above.</div>}</div>}
          {tab === "snippets" && <div className="preference-content"><p>Save phrases you use often. Snippets are kept locally in this workspace.</p><form className="snippet-form" onSubmit={addSnippet}><div className="two-field-row"><label>Shortcut label<input value={snippetLabel} onChange={(event) => setSnippetLabel(event.target.value)} placeholder="e.g. Intro" /></label><label>Expands to<textarea rows={2} value={snippetContent} onChange={(event) => setSnippetContent(event.target.value)} placeholder="The words to insert…" /></label></div>{error && <div className="field-error" role="alert">{error}</div>}<button className="button button-primary button-small"><Plus size={14} /> Add snippet</button></form><div className="saved-snippet-list">{state.preferences.snippets.map((snippet) => <div className="saved-snippet" key={snippet.id}><div className="saved-snippet-copy"><strong title={snippet.label}>{snippet.label}</strong><span title={snippet.content}>{snippet.content}</span></div><button className="icon-button subtle danger-hover" onClick={() => { updatePreferences({ snippets: state.preferences.snippets.filter((item) => item.id !== snippet.id) }); toast.success("Settings saved"); }} aria-label={`Remove ${snippet.label}`}><Trash2 size={15} /></button></div>)}{state.preferences.snippets.length === 0 && <div className="empty-inline">No snippets saved yet. Add one above.</div>}</div></div>}
          {tab === "dictionary" && <div className="preference-content"><p>Add names and terms you want to keep consistent in your voice notes.</p><form className="inline-add-form" onSubmit={addWord}><input value={wordInput} onChange={(event) => setWordInput(event.target.value)} placeholder="Add a word or name" /><button className="button button-primary button-small"><Plus size={14} /> Add word</button></form>{error && <div className="field-error" role="alert">{error}</div>}<div className="dictionary-list">{state.preferences.dictionary.map((word) => <span className="dictionary-word" key={word}>{word}<button onClick={() => { updatePreferences({ dictionary: state.preferences.dictionary.filter((item) => item !== word) }); toast.success("Settings saved"); }} aria-label={`Remove ${word}`}><X size={13} /></button></span>)}</div>{state.preferences.dictionary.length === 0 && <div className="dictionary-empty"><BookText size={23} /><strong>Your dictionary is a blank page.</strong><span>Add a name, phrase, or term to get started.</span></div>}</div>}
          {tab === "contacts" && <div className="preference-content contacts-content">
            <p>Save people you write to. Voxly matches spoken names on this device and never sends your contacts to an AI service.</p>
            <form ref={contactsFormHighlight.ref} className={`contact-form${contactsFormHighlight.className ? ` ${contactsFormHighlight.className}` : ""}`} onSubmit={(event) => void saveContact(event)}>
              <label>Display name<input value={contactName} onChange={(event) => setContactName(event.target.value)} placeholder="Name" required /></label>
              <label>Email address<input type="email" value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} placeholder="name@example.com" required /></label>
              <label>Spoken names and aliases<input value={contactAliases} onChange={(event) => setContactAliases(event.target.value)} placeholder="Separate aliases with commas" /></label>
              {error && <div className="field-error" role="alert">{error}</div>}
              <button className="button button-primary button-small" type="submit" disabled={contactBusy}>
                <Plus size={14} /> {editingContactId ? "Save contact" : "Add contact"}
              </button>
              {editingContactId && <button className="text-button" type="button" onClick={() => { setEditingContactId(null); setContactName(""); setContactEmail(""); setContactAliases(""); }}>Cancel edit</button>}
            </form>
            {contactsLoading && <SkeletonList count={2} />}
            {contactsError && <div className="inline-error-retry" role="alert"><span>{contactsError}</span><button className="button button-secondary button-small" type="button" onClick={() => void loadContacts()}>Retry</button></div>}
            <div className="contact-list">
              {contacts.map((contact) => <article className="contact-card" key={contact.id}>
                <div className="contact-card-copy"><strong title={contact.displayName}>{contact.displayName}</strong><span title={contact.email}>{contact.email}</span>{contact.aliases.length > 0 && <small title={contact.aliases.join(", ")}>{contact.aliases.join(", ")}</small>}</div>
                <button className="text-button" type="button" disabled={contactBusy} onClick={() => { setEditingContactId(contact.id); setContactName(contact.displayName); setContactEmail(contact.email); setContactAliases(contact.aliases.join(", ")); setError(null); }}>Edit</button>
                <button className="icon-button subtle danger-hover" type="button" disabled={contactBusy} onClick={() => void removeContact(contact.id)} aria-label={`Remove ${contact.displayName}`}><Trash2 size={15} /></button>
              </article>)}
              {!contactsLoading && contacts.length === 0 && <div className="empty-inline">No contacts yet. Add one above.</div>}
            </div>
          </div>}
          {error && tab === "styles" && <div className="field-error" role="alert">{error}</div>}
        </section>
      </div>
    </div>
  );
}
