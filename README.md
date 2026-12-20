# Sermonizer

> https://sermonizer.web.app 

> only chosen google accounts can **Authenticate** to use model api
  - `andry.nasief@gmail.com`
  - `stphilopater.stmina@gmail.com`
  - `davidgobran7@gmail.com`
  - `spsmdevs@gmail.com`

> ``Model #3: SmartFilter Sermonizer``
  - Free (within the api limits)
  - basically Model #2 with the exact same instructions & settings
  - I wanted Gemini to keep translating while 2 other models check its work
    1. Gemini 4 Live transcribes the Arabic & displays the English translation right away
    2. GLM-4.7-Flash & Gemini 3.5 Flash-Lite take turns comparing the Arabic to the English
    3. they check if the translation makes sense in the context of the sermon -> biblical story / Coptic Orthodox teachings / common sense
    4. if something is clearly wrong, they only change that part of the caption
  - for example, if the priest says "موسى" & Gemini translates it as "David", all I want changed is "David" to "Moses"
  - if Gemini says "at once" instead of "immediately", there's nothing to fix
  - even if the priest himself mixes up a biblical fact, SmartFilter can correct it. The original translation is still in the review download
  - if both reviewers run out of requests, Model #2 keeps going

```mermaid
flowchart TD
    A[Arabic audio] --> G[Gemini 4 Live]
    G -->|right away| C[English captions]
    G -->|Arabic + English| R[GLM & Flash-Lite take turns reviewing]
    R -->|only if needed| C
```

> ``Model #2: Gemini 4 Live Translate``
  - Gemini model
  - Free
  - This model has a custom "instructions" option
    1. ran it on ~130mins worth of sermons
    2. ChatGPT-6.3 Astra analyzed the output
    3. used the analysis to make the Gemini model context-intelligent
    4. its now trained on different sermon priests & topics
      - selective dictionary
      - coptic liturgical terminology
      - recognition of Egyptian words with multiple contextual meanings
      - recognition of English words pronounced with Egyptian accents
      - better interpretation of conversational expressions
      - track characters and pronouns throughout stories
      - distinguish literal meanings from spiritual expressions
      - attempt to understand metaphors throughout an explanation
  - Now this model is definetly better in terms of price, translation, and context intelligence.

> ``Model #1: OpenAI Realtime Translate``
  - OpenAI model
  - ~$1.60 / 30mins

> Mac audio → BlackHole 2ch (download) → Browser → OpenAI → English captions

  ### Keyboard Shortcuts

| Key | Action | Description |
|-----|--------|-------------|
| `F` | Filter | Replaces last two displayed lines with `[unclear]` |
| `C` | Clear | Clears all captions without interrupting live translation. |
| `Esc` | Exit | Exits fullscreen. |