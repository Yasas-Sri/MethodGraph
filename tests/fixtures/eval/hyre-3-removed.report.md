# MethodGraph evaluation

Prediction: openai_compatible `fixture-model` (temperature 0.0); prompts: extract_edges v1, extract_nodes v1, extract_reproducibility v1, group_stages v1

| Paper | Nodes P | Nodes R | Nodes F1 | Type | Edges F1 strict | Edges F1 relaxed | Stage ARI | Contrib. | Phase | Attr P | Attr R | Checklist status | Checklist value | related_to | Quotes exact | Quotes failed | Valid 1st | Valid after repair | Halluc. | Calls | Time (s) | Peak RSS (MB) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| hyre-sample | 1.00 | 0.87 | 0.93 | 1.00 | 0.90 | 0.90 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 | 1.00 | 0.00 | 0.75 | 0.10 | 0.75 | 0.88 | – | 10 | 120.00 | 812 |

Evidence support rate is a manual sample (§4); hallucination rate needs `not_in_paper` in the alignment file. Checklist value agreement is automatic (token-set ratio ≥ 80 on `found` items). – = not applicable.

## hyre-sample

- Missed reference nodes (3): BM25 hard-negative mining, FAISS passage index, Pointwise monoBERT reranker
- Unmatched predicted nodes (0): none
