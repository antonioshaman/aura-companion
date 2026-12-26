# Aura Local AI

Feature · Approved scope · AI-authored

## Problem
Self-hosted Aura users need coding assistance without a cloud account or token fees. The machine running Aura can differ from the browser. The landing site and the maintainer’s installation must never provide compute or relay prompts.

## 1. Find a suitable model
When I configure my own Aura installation, I want to see what fits so I can avoid exhausting my machine.
- Given a local installation, when I open Local AI, then I see CPU, memory, graphics, free disk and the location of inference.
- Given limited resources, when I view Qwen4 and smaller models, then recommendations explain resource estimates and uncertainty.
- Given missing Ollama, when I check availability, then I see setup guidance and no silent download.
- Given a private model server, when I select it, then local machine estimates are never attributed to that server.

## 2. Manage models
When I need local inference, I want to control downloads and reclaim disk space.
- Given sufficient capacity, when I confirm an installation, then I see progress and its final outcome.
- Given an interrupted download, when I retry, then only a verified installation becomes usable.
- Given an installed model, when I cancel removal, then it remains available.
- Given an idle model, when I confirm removal, then it disappears without deleting conversation history.

## 3. Work offline
When I open a project, I want to ask questions and approve changes without sending work to cloud providers.
- Given a prepared offline installation, when I submit a message, then the selected model streams a response without a cloud login.
- Given a proposed file change or terminal command, when I decline, then it has no effect.
- Given a proposed project edit, when I approve it, then only the reviewed action runs and its result is visible.
- Given saved messages, when I reopen the conversation, then history and model identity return without repeating actions.
- Given a disconnected model, when I send a message, then Aura reports failure without switching providers.
- Given an ineligible installation, when I request local inference, then no model runs.

## Boundaries
Always use the operator’s own resources. Preserve ordinary Claude and Codex sessions.
Ask first before installing, removing or executing actions. Clearly identify any remote destination.
Never use owner endpoints, cloud models, automatic failover or central billing.

## Assumptions
Explicit operator opt-in. The operator controls the model host. Offline operation assumes preinstalled dependencies and excludes network-dependent user commands. Local Council, MLX, LM Studio and llama.cpp are deferred.
