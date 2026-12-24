# @editor-platform/research-core

The pure model of the Research Editor: one study with its questionnaires, responses, interviews,
evidence, themes, findings, journeys, personas and actions. It does not depend on React or the DOM.
The design and its rules K1–K5 are in [docs/research/design.md](../../docs/research/design.md).

| Purpose                                  | Entry                                                                                                                                        |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Validate one content (K1, K2)            | `researchProblem`, `isResearchContent`, `assertResearchContent`, `researchInvalidReason`                                                     |
| Edit                                     | `prepareResearchEdit` for screens and imports, `buildResearchEdit` for `research.edits` operations, `applyResearchEdits` for the shared step |
| Judge a whole proposal (K3)              | `researchTransitionProblems`                                                                                                                 |
| List, rewrite and remove references (K4) | `referencesTo`, `rewriteReferences`, `removeEntity`, `removeStage`                                                                           |
| Analyse (K5)                             | `aggregate`, `researchMatrix`, `observation`, `population`, `findingStatus`, `resolveEvidence`, `prioritizedActions`                         |
| CSV and pasted transcripts               | `parseParticipantsCsv`, `parseResponsesCsv`, `participantsCsv`, `responsesCsv`, `aggregateCsv`, `actionsCsv`, `parseTranscript`              |
| Select and trace elements                | `addressOf`, `resolveAddress`, `moveAddress`                                                                                                 |

Responses, interviews, transcripts, evidence and published questionnaires have IDs computed from
their own content, so a changed observation never keeps its ID. A command prepared by
`prepareResearchEdit` throws `stale-edit` when the content has changed since.

`./sample` has a small synthetic study for demonstrations and tests.
