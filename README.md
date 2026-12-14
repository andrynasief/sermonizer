1. Design should keep the same system we use at church but with better display and functionality.
    - Frontend is designed to display AI translated text chunks in clean way instead of everything being on the screen.
    - Frontend is a webapp but the backend will be local to avoid extra latency.
    - Idk if transcribing will be in the web-app itself or teh backend yet.

2. Idea is to have an AI running locally translating Arabic to English.
    - After transcribing the Arabic... (either Egyptian or MSA)
    - AI starts translating text into chunks (this helps with context)
    - Maybe I can use LoRA to train the AI to usemore church related vocab