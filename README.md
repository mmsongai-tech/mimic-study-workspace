# MIMIC 研究工作台 · MIMIC Study Workspace

> 中文在前，English below.

## 中文

**这是什么：** 一个在您自己电脑上运行的临床研究工具。您用中文或英文提出一个研究问题，平台先把它整理成**分析计划**（人群、暴露、对照、结局和方法），您确认后，它在您自己的 MIMIC-IV 数据副本上完成分析，并生成中英文报告（Word、Markdown 或纯文本）。

- AI 模型在本机运行（Ollama）。
- 数据不会离开您的电脑。
- 平台不调用任何在线 AI 服务。
- 如果您请 AI 编程助手帮忙安装（见下文）：平台本身仍然不往外发送任何东西，但助手是在线 AI，请遵守那一节的规则。

**谁可以用：** 只有本人持有 PhysioNet 授权、可以使用 MIMIC-IV 的人。本仓库**不含任何 MIMIC 数据**，您需要自备从 PhysioNet 下载的 `mimic-iv-3.1.zip`。

**当前状态：** 研究原型，用于小范围试用（版本见 `package.json`）。结果是观察性数据中的关联，未经临床审核或外部验证，**不能用于临床决策**。

### 安装和使用

推荐使用 **Mac**。请按照对应的指南逐步操作：

- Mac：[docs/client-guide/macos.md](docs/client-guide/macos.md)
- Windows（**试验版**：通过 WSL2 运行，尚未在真实 Windows 电脑上测试）：[docs/client-guide/windows.md](docs/client-guide/windows.md)

需要准备：

- 内存至少 16 GB（Windows 推荐 32 GB），硬盘可用空间 50–60 GB；
- **MIMIC-IV 数据文件 `mimic-iv-3.1.zip`**（约 10.6 GB）：用您本人的 PhysioNet 授权账号登录 [MIMIC-IV 3.1 页面](https://physionet.org/content/mimiciv/3.1/)，在页面下方 Files 里点 “Download the ZIP file” 下载这一个文件。**不要解压，也不要改名**；以前用 wget 下载的文件夹不能用；
- 第一次安装 Mac 约 1–3 小时、Windows 约 2–4 小时，大部分时间可以离开。

请从 GitHub 的 **Releases（发布）页**下载对应系统的安装包（https://github.com/mmsongai-tech/mimic-study-workspace/releases/latest ，不需要 GitHub 账号），不要使用绿色的 Code 按钮。发布页上写明了要下载哪个文件、要准备什么。

### 推荐：请 AI 编程助手陪您安装

我们推荐这样安装。**AI 编程助手**是在您电脑上读说明、替您运行命令的 AI 程序，例如 OpenAI 的 Codex（需要 ChatGPT 账号，可能要付费）；在中国大陆可能无法直接使用，国内的同类工具也是在线 AI，规则相同。我们用 Codex 试过：只告诉它本仓库链接（https://github.com/mmsongai-tech/mimic-study-workspace ）和 MIMIC 数据文件的位置，它就陪我们走完了整个安装：按指南运行命令，出错时一起看错误信息。指南里保护数据的做法和提示词是之后加上的，还没有和任何助手一起测试过。

- **这类助手也是在线 AI：** 它会把读到的文字发送到提供它的公司的服务器上，而 PhysioNet 的数据使用协议不允许把 MIMIC 数据发给这类服务。**助手读到什么，由您负责。**
- **批准命令管不住读文件：** 助手请您批准的，通常只是运行命令和修改文件；读文件一般不先问您，Codex 默认还会直接运行命令。真正保护数据的，是助手遵守本平台给它的规则，以及您在哪个文件夹里打开它。
- **怎么做：** 先按指南放好数据文件、解压安装包，再在安装包的 `source` 文件夹里打开助手（不要在个人文件夹或 `mimic` 文件夹里打开），把指南里“推荐：请 AI 编程助手陪您安装”一节的提示词复制给它。
- 启动工作台、提问和看结果由您自己做；分析结果不要交给任何在线 AI 工具（见下面的“数据规则”）。

### 可以问的问题

本版本接受七类问题。提问页上有每一类的填空格式：

| 类型 | 例如 |
|---|---|
| 用药 vs 不用药 | 在【人群】中，使用【药物】与不使用相比，【结局】有何差异？ |
| 药物 A vs 药物 B | 在【人群】中，使用【药物 A】与使用【药物 B】相比，【结局】有何差异？ |
| 指标与结局 | 在【人群】中，【化验值、生命体征或评分】与【结局】有何关联？ |
| 指标的变化 | 在【人群】中，使用【药物】后【指标】在【时间段】内的变化，与不使用相比有何不同？ |
| 性别或亚组差异 | 在【人群】中，使用【药物】与不使用相比，对【结局】的效果是否因【性别，或是否合并某病】而不同？ |
| 预测 | 在【人群】中，能否用【预测因素】预测【结局】？ |
| 描述 | 描述【人群】的【特征】，（如需分组）按【分组】分组。 |

**性别或亚组差异：** 平台在每个性别（或有无某病）内分别估计疗效，并检验两者是否不同（交互作用 P 值）。

**本版本暂不支持：** 剂量-反应、中介分析。问题中含有这些部分时，平台会自动改写为最接近的可分析问题（如整体效应、用与不用的比较），在计划里注明改了什么，由您确认。

### 数据规则

平台生成的所有结果都来自 MIMIC-IV，只能与同样持有 PhysioNet 授权的人分享。

不要把以下内容上传到在线 AI 工具、网盘、公开的 issue 或群聊：

- MIMIC 数据；
- 平台生成的结果和报告；
- 结果截图。

反馈问题时，只把错误文字和出问题那一步的名字私下发给联系人；不要发人数、结果数字、报告或结果截图。

---

## English

**What it is:** a clinical research tool that runs on your own computer. You ask a research question in Chinese or English. The platform turns it into an **analysis plan** (population, exposure, comparator, outcome and method). After you confirm the plan, it runs the analysis on your own copy of MIMIC-IV and writes reports in Chinese and English (Word, Markdown or text).

- The AI model runs locally (Ollama).
- No data leaves your computer.
- No online AI service is called.
- If an AI coding assistant helps you install it (see below): the platform itself still sends nothing, but the assistant is online AI, so keep to the rules in that section.

**Who may use it:** only people who personally hold PhysioNet credentialed access to MIMIC-IV. This repository contains **no MIMIC data**; you need your own `mimic-iv-3.1.zip` from PhysioNet.

**Status:** a research prototype for a small pilot (version in `package.json`). Results are observational associations. They have not been reviewed by clinicians or validated externally, and **must not be used for clinical decisions**.

### Install and use

A **Mac** is recommended. Follow the guide for your system step by step:

- Mac: [docs/client-guide/macos.md](docs/client-guide/macos.md)
- Windows (**experimental**: runs through WSL2, not yet tested on a real Windows PC): [docs/client-guide/windows.md](docs/client-guide/windows.md)

You need:

- 16 GB of memory or more (32 GB recommended on Windows) and 50–60 GB of free disk space;
- **the MIMIC-IV data file `mimic-iv-3.1.zip`** (about 10.6 GB): sign in with your own PhysioNet credentialed account, open the [MIMIC-IV 3.1 page](https://physionet.org/content/mimiciv/3.1/) and, under Files at the bottom, click “Download the ZIP file” to get this single file. **Do not unzip or rename it**; a folder downloaded earlier with wget does not work;
- 1–3 hours for the first installation on a Mac, 2–4 hours on Windows, mostly unattended.

Download the package for your system from the GitHub **Releases** page (https://github.com/mmsongai-tech/mimic-study-workspace/releases/latest , no GitHub account needed), not from the green Code button. The Releases page says which file to download and what to prepare.

### Recommended: let an AI coding assistant guide the installation

We recommend installing this way. An **AI coding assistant** is an AI program on your computer that reads instructions and runs commands for you, for example OpenAI's Codex (needs a ChatGPT account, may cost money); it may not be directly available in mainland China, and similar domestic tools are online AI too, under the same rules. We tried it with Codex: given only this repository's link (https://github.com/mmsongai-tech/mimic-study-workspace) and the location of the MIMIC data file, it guided us through the whole installation, running the guide's commands and reading error messages with us. The data safeguards and the prompt in the guides were added afterwards and have not yet been tested with any assistant.

- **These assistants are online AI too:** they send what they read to their company's servers, and the PhysioNet credentialed data use agreement does not allow MIMIC data to be sent to such services. **You are responsible for what the assistant reads.**
- **Approving commands does not cover reading files:** what an assistant asks you to approve is usually running commands and changing files; it usually reads files without asking, and Codex by default also runs commands without asking. What protects the data is the assistant following the platform's rules for it, and the folder you open it in.
- **How:** first place the data file and unzip the package as the guide says, then open the assistant in the package's `source` folder (never in your home folder or the `mimic` folder) and copy the prompt from the guide's section "Recommended: let an AI coding assistant guide the installation" into it.
- You start the workspace, ask questions and read results yourself; never give analysis results to an online AI tool (see "Data rules" below).

### What you can ask

This version accepts seven kinds of questions:

- drug vs no drug;
- drug A vs drug B;
- a measurement (lab value, vital sign or score) and an outcome;
- change in a measurement;
- whether a drug's effect differs by sex or by a condition (interaction test, with the effect in each group);
- prediction;
- description of a population.

The question page shows a fill-in format for each. **Not in this version:** dose-response and mediation. Such a part is rewritten automatically into the nearest question this version can analyse (such as the overall effect or use vs no use); the plan says what was changed, and you confirm it.

### Data rules

Every result is derived from MIMIC-IV and may be shared only with people who hold PhysioNet credentialed access.

Never upload any of the following to online AI tools, cloud drives, public issues or group chats:

- MIMIC data;
- results and reports;
- screenshots of results.

When reporting a problem, send only the error text and the name of the step, privately, to your contact; never patient counts, result numbers, reports or screenshots of results.

---

## For developers / 开发者

- Repository rules: [AGENTS.md](AGENTS.md). Its first section is for AI assistants that help someone install or run the tool; [CLAUDE.md](CLAUDE.md) points Claude Code to it. The client package also has `.claude/settings.json` and `.cursorignore`, which keep Claude Code's and Cursor's own file tools out of `.local` and zip files (the release export adds them; the development repository has neither).
- Scope and standards: [docs/PROJECT_BRIEF.md](docs/PROJECT_BRIEF.md), [docs/DELIVERY_PIPELINE.md](docs/DELIVERY_PIPELINE.md) (evidence levels L1–L5), [docs/ENGINEERING_STANDARD.md](docs/ENGINEERING_STANDARD.md).
- Setup details and the run folder layout: [docs/SETUP_NEW_MACHINE.md](docs/SETUP_NEW_MACHINE.md).
- Checks: `npm run typecheck`, `npm test`.
- Backend code is organised by business domain under `backend/src/`, the web app under `frontend/question-workspace-app/`, statistical methods in R under `backend/src/study-analysis/runtimes/r/`.

## License and attribution / 许可与引用

- **Code license:** the code is released under the MIT License ([LICENSE](LICENSE)).
- **Data terms:** MIMIC-IV data is not part of this repository and is governed by the PhysioNet credentialed health data use agreement.
- **Citation:** if you publish work that used this tool, cite MIMIC-IV and PhysioNet as shown on the MIMIC-IV project page at physionet.org.
- **No affiliation:** this project is not affiliated with or endorsed by the MIT Laboratory for Computational Physiology or PhysioNet.
