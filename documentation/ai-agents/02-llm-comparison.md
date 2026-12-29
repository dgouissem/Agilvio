# 2. Which open-weight language model

Facts checked on **29 December 2026**. This market changes every few weeks: check the model's page again before you decide.

**On this page:** [Recommendation](#recommendation) · [Open source or open weights?](#open-source-or-open-weights) · [Comparison](#comparison) · [Why these choices](#why-these-choices) · [By task](#by-task) · [Cost](#cost-rent-the-answer-or-the-machine) · [What is not proven](#what-is-not-proven) · [Sources](#sources)

## Recommendation

| Need | Model | Licence | Why |
|---|---|---|---|
| **1. Best overall** | **Qwen3.8-27B** | Apache 2.0 | Strongest published results of the models that fit **one** GPU, and rentable in the EU |
| **2. Requirements engineering** | **Qwen3.8-27B**, to confirm against **Gemma 4 31B** | Both Apache 2.0 | Best published instruction-following in this size. Gemma has the better proof for many languages |
| **3. Code and technical specifications** | **DeepSeek-V4.1-Flash** rented in the EU; Qwen3.8-27B when self-hosted | MIT; Apache 2.0 | Ahead of the smaller models on coding tests (DeepSWE 77.0, against 61.8 for Qwen4-35B), and cheaper per answer. Too large to host ourselves |
| **4. Local development** | **Qwen3.5-9B** | Apache 2.0 | A 6.6 GB file, for an 8 to 12 GB graphics card. The `fake` provider stays the default |
| **5. Production** | **Start** with open models rented on OVHcloud AI Endpoints (EU). **Later**, vLLM on one H100 when a customer requires it | | Same models, same API. About a cent or two per draft instead of about EUR 2,000 a month |

**These are candidates, not a final choice.** No public test measures requirements writing in French and English. The project's own [blind test](../../docs/ai.md#choosing-the-provider-the-blind-test-us-501) decides, and it can run now on its 20 invented items.

## Open source or open weights?

Three different things are often called "open source":

| Kind | What you get | Examples |
|---|---|---|
| **Open source** in the [OSI definition](https://opensource.org/ai) | Weights, the training code and enough information about the training data to rebuild it | OLMo, Pythia, on OSI's list of models that passed. Apertus (Switzerland) aims for the same openness |
| **Open weights, free licence** (Apache 2.0, MIT) | The model file, for any use, also commercial. Not the training data | Qwen3.8-27B, Qwen4-35B-A3B, Qwen3.5-9B, Gemma 4, Mistral Small 4, DeepSeek-V4.1-Flash, gpt-oss, GLM-5.3-Flash, Muse Glimmer |
| **Weights available, restricted licence** | The file, with conditions on who uses it and how | See the next table |

**None of the recommended models is open source in the strict sense.** They are open weights under a free licence. That covers what this project needs: commercial use, self-hosting, no user limit, and no way for the owner to withdraw a version already downloaded.

### Licences to avoid here

| Model | Condition | Effect for this project |
|---|---|---|
| Llama 3.3, Llama 4 | Meta's permission above 700 million monthly users; "Built with Llama" shown; rules on use | Usable, but with duties and no advantage. Meta's newer open model is Muse Glimmer (Apache 2.0) |
| Mistral 5 (preview), Mistral Large 4 | A separate contract to sell the model as a service. For Mistral 5 also above USD 1 billion yearly revenue | A lawyer must say whether a multi-company SaaS counts |
| Mistral Medium 3.5 | Modified MIT with an exception for companies with large revenue | Same question |
| Kimi K3 | A separate contract for hosting businesses above USD 20 million | Same question, and far too large |
| MiniMax M3 | Non-commercial by default | Excluded |
| Qwen3.8-Flash-Next, Qwen3.8-2.4T | Qwen's own licences, **not** Apache | Not every Qwen is free. Check each one |

The CI licence check covers npm packages only. Model licences need their own list ([page 8](08-security-and-governance.md#model-register)).

## Comparison

Models with a free licence. "Active" is the part used for each word: less active means faster.

| | Qwen3.8-27B | Qwen4-35B-A3B | Gemma 4 31B | Mistral Small 4 | DeepSeek-V4.1-Flash | gpt-oss-120b | Qwen3.5-9B |
|---|---|---|---|---|---|---|---|
| **Licence** | Apache 2.0 | Apache 2.0 | Apache 2.0 | Apache 2.0 | MIT | Apache 2.0 | Apache 2.0 |
| **From** | Alibaba, China | Alibaba, China | Google, US | Mistral, France | DeepSeek, China | OpenAI, US | Alibaba, China |
| **Size (active)** | 27B (all) | 35B (3B), 57B with its extra tables | 31B (all) | 119B (6.5B) | 552B (8B in, 16B out) ¹ | 117B (5.1B) | 9B (all) |
| **Context, tokens** | 262K | 1M | 256K | 256K | 1M | 128K | 262K |
| **Reasoning** (GPQA Diamond) | 89.2 | 86.9 | 84.3 | 71.2 | not given | not given | 81.7 |
| **Following instructions** (IFBench) | **79.5** | not given | not given | not given | not given | not given | 64.5 |
| **Code** | 61.7 SWE-bench Pro | 61.8 DeepSWE | 80.0 LiveCodeBench ² | not given | 77.0 DeepSWE | not given | 65.6 LiveCodeBench ² |
| **Languages** | Number not given | Number not given | 35+ ready, trained on 140+; MMMLU 88.4 | 24 | Not given | Not given | 201; MMMLU 81.2 |
| **Enforced JSON** | Yes ³ | Yes ³ | Yes ³ | Yes, native too | Yes ³ | Yes, native too | Yes ³ |
| **GPU memory** | 28 GB (FP8), 18 GB (4-bit) | about 67 GB (FP8), 41 GB (4-bit) | 19 GB (4-bit) | about 74 GB (4-bit) | about 510 GB | 80 GB | 6.6 GB (4-bit) |
| **Smallest sensible server** | 1 × L40S or H100 | 1 × H100 | 1 × H100 | 2 GPUs | 8 × H100 | 1 × H100 | 1 × L4 |
| **On OVHcloud AI Endpoints** | Yes | No | Only its 26B version | No (Small 3.2 is) | Yes, build 1017 | Yes | Yes |
| **Price there**, USD per million tokens, in / out | 0.47 / 3.19 | | | | 0.31 / 1.25 | 0.09 / 0.47 | 0.12 / 0.18 |

¹ Its Hugging Face page counts 763B in the published file. ² LiveCodeBench v6; Qwen3.8-27B has 90.3 on the same test. ³ Enforced by the server that runs the model (vLLM, or OVHcloud), not by the model.

**How to read it.** The scores come from the makers' own pages, on different tests and settings. A gap of a few points means nothing. "Not given" means that page doesn't say.

**Speed** is not in the table, because no comparable measurement was found. In theory the models with a small active part answer faster. Phase 2 measures it.

**Also looked at:** GLM-5.3-Flash (MIT, 320B, tagged English and Chinese only), Muse Glimmer 30B (Apache 2.0, IFBench 77.0: a good reserve), Apertus 1.5 (8B and 70B, Apache 2.0: the choice if a customer demands fully open training), Nemotron and Granite (no advantage found for this use).

## Why these choices

**Qwen3.8-27B before the newer Qwen4-35B-A3B.** Qwen4 came out on 3 December 2026. It promises more speed and a longer context, but it needs more than twice the memory in FP8, its page gives no instruction-following score, and OVHcloud doesn't offer it yet. Include it in the blind test, and look again in spring.

**Not Mistral Small 4, although it is French.** It is a fair candidate if a customer wants a European maker. But it needs several GPUs, its published reasoning score is clearly lower, and OVHcloud offers only its predecessor. Mistral's own API already works in the platform.

**DeepSeek for technical work, with a condition.** The score above is for the build of 14 December; OVHcloud offers the one of 17 October, so the blind test must use that one. Rented from OVHcloud, the text goes to OVHcloud, not to DeepSeek. **Never use DeepSeek's or Alibaba's own API for customer text.** Some customers refuse Chinese models whatever the hosting. For them: Gemma 4 or Mistral.

**One small language model for search, later:** `bge-m3` (MIT, 1,024 numbers per text, 100+ languages). Others score higher, but this one is on OVHcloud and also runs on an ordinary processor, so the same vectors work everywhere.

## By task

Two model levels are enough: **standard** (Qwen3.8-27B) and **technical** (DeepSeek-V4.1-Flash). More would be work without proof of a gain.

| Task | Level | Thinking | What matters |
|---|---|---|---|
| Business requirements analysis | Standard | Yes | Finding what is missing, not inventing it |
| Functional and non-functional requirements | Standard | Yes | Measurable targets, or an open question |
| User stories | Standard | Yes | Splitting well; the choice of slices matters more than the wording |
| Acceptance criteria | Standard | No | Strict Given / When / Then shape |
| Functional specifications | Standard | Yes | Long and consistent, written section by section |
| Technical specifications | **Technical** | Yes | Knowledge of architecture |
| Traceability | None, then standard | No | **Code finds the gaps**; the model only explains them |
| Backlog refinement | Standard | No | Comparing many short texts |
| Sprint planning, task breakdown | Code, then **technical** | No | Sums and dependencies are code, not AI |
| Documentation, summaries, translation | Standard | No | Faithful to the source, right language |

**Thinking** means the model reasons before it answers. It helps with hard tasks, takes longer, and its words are billed as output.

## Cost: rent the answer, or the machine

Worked example: one draft reads 6,000 tokens and writes 1,500, or about 5,500 with thinking.

| | Price | Per draft | 1,000 drafts a month | 20,000 drafts a month |
|---|---|---|---|---|
| **OVHcloud AI Endpoints**, Qwen3.8-27B | USD 0.47 / 3.19 | USD 0.008, or 0.02 thinking | **USD 8 to 20** | USD 150 to 410 |
| Own H100, OVHcloud | EUR 2.80 an hour | | EUR 2,044 | EUR 2,044 |
| Own L40S, OVHcloud | EUR 1.40 an hour | | EUR 1,022 | EUR 1,022, if it keeps up |
| Own A100, Azure Paris | EUR 4.31 an hour | | EUR 3,146 | EUR 3,146 |

- **An own GPU pays off at 100,000 drafts a month or more.** The pilot will make a few thousand at most. Machines are counted day and night (730 hours), one machine, no spare.
- The reason to self-host is therefore **a customer's rule** ("no text leaves our environment"), not money.
- Azure Container Apps offers GPUs that stop when idle. In **France Central** only the small T4 (16 GB): enough for Qwen3.5-9B, not for the recommended model. The larger A100 exists in Sweden Central and Italy North, so in the EU but outside France.
- **Data on AI Endpoints:** OVHcloud states that the service runs in the EU, that customer text is neither stored nor used for training, and that only its batch service stores data for a time. **Not verified here:** the contract itself. Read it, and sign the data processing agreement, before real data.
- **Rented models retire.** Several of its models end in January and February 2027. Expect to test a new version about once a year. An own server keeps the same model as long as you want.

## What is not proven

| Open point | How to close it |
|---|---|
| Quality on **our** forms, in French and English | Blind test, phase 2. No model was run for this document |
| The other 20 languages | Test the languages a real customer uses |
| Speed with several users at once | Load test, phase 2 |
| Turning thinking off on OVHcloud | Its page mentions control of it, without details. Try it in phase 2 |
| Enforced JSON with our real forms on OVHcloud | Listed as supported. Try it in phase 2 |

Published studies call for modesty too. A 2026 benchmark of Gherkin scenarios found nearly all outputs valid in syntax, but [only about 78 % loaded in the test runner](https://www.mdpi.com/2673-2688/7/9/359), with small quality differences between models and a cost difference of about 157 times. It saw self-hosting as the main advantage of open models. In short: **good checks matter more than the last few points of model quality.**

## Sources

Model pages on Hugging Face: [Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B) · [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) · [Qwen3.5-9B](https://huggingface.co/Qwen/Qwen3.5-9B) · [Gemma 4 31B](https://huggingface.co/google/gemma-4-31B-it) · [Mistral Small 4](https://huggingface.co/mistralai/Mistral-Small-4-119B-2603) · [Mistral 5 Nano preview](https://huggingface.co/mistralai/NemoChonk-Nano-95B-A7B-Preview) · [Mistral Large 4](https://huggingface.co/mistralai/Mistral-Large-4-1T-A52B) · [Mistral Medium 3.5](https://huggingface.co/mistralai/Mistral-Medium-3.5-128B) · [DeepSeek-V4.1-Flash](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1214) · [gpt-oss-120b](https://huggingface.co/openai/gpt-oss-120b) · [GLM-5.3-Flash](https://huggingface.co/zai-org/GLM-5.3-Flash) · [Muse Glimmer](https://huggingface.co/blog/muse-glimmer) · [Llama 3.3](https://huggingface.co/meta-llama/Llama-3.3-70B-Instruct) · [bge-m3](https://huggingface.co/BAAI/bge-m3)

Sizes, memory and licences side by side: [Morph](https://www.morphllm.com/best-open-source-llm) · [Own Your Mind](https://ownyourmind.ai/resources/open-weight-model-comparison/) · [Qwen3.8-27B GPU needs](https://enzu.com/qwen-3-8-27b-gpu-requirements.php) · [Qwen4 memory](https://vdf.ai/blog/qwen-4/) · [release history](https://hidekazu-konishi.com/entry/open_weights_llm_release_history_and_timeline.html) · [embedding models](https://gpuwerk.com/blog/best-open-embedding-models/)

Hosting and prices: [AI Endpoints catalogue](https://www.ovhcloud.com/en/public-cloud/ai-endpoints/catalog/) · [its data handling, by a third party](https://optinest.de/ai-infrastructure/providers/inference-apis/ovhcloud-ai-endpoints-models-prices-and-data-processing) · [OVHcloud GPU prices](https://www.ovhcloud.com/fr/public-cloud/prices/) · [A100 in Paris](https://intelaris.ch/en/compute-prices/a100/fr) · [Azure serverless GPU regions](https://learn.microsoft.com/en-us/azure/container-apps/gpu-serverless-overview)

Definition: [OSI Open Source AI Definition](https://opensource.org/ai) and its [list of models checked](https://opensource.org/ai/faq)

**Next:** [3. Agent architecture](03-agent-architecture.md)
