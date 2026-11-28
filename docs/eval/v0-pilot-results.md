# Live TypeScript Pipeline Evaluation Scorecard

Date: **2026-11-28** · Branch: `feat/pipeline-photo-triage` · Models: `gemini-4-hydrogen` (`low` for photo triage, `medium` for transcript extraction) · Eval CLI: `npm run eval -- --mode=live`  
Raw JSON artifact: [live_scorecard_latest.json](live_scorecard_latest.json)

---

## 5-Visit Synthetic Ground-Truth Scorecard

| Visit | Difficulty | Overall | Values | Anti-Halluc. | Photo Slots | Quality | High Flags | Ready Match | Latency |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `visit_01_old_cabinet_frankfurt` | tricky | **96.8%** | **100.0%** | **100.0%** | 81.8% | **100.0%** | **100.0%** | **PASS** | 51.0s |
| `visit_02_asbestos_roof_tank_conflict` | tricky | **100.0%** | **100.0%** | **100.0%** | **100.0%** | **100.0%** | **100.0%** | **PASS** | 30.9s |
| `visit_03_clean_ready_for_quote` | clean_control | **97.0%** | **100.0%** | **100.0%** | 80.0% | **100.0%** | **100.0%** | **PASS** | 30.3s |
| `visit_04_heritage_oil_close_neighbor` | edge_case | **96.3%** | **100.0%** | **100.0%** | 75.0% | **100.0%** | **100.0%** | **PASS** | 32.1s |
| `visit_05_combi_shading_existing_pv` | edge_case | **94.4%** | **100.0%** | **100.0%** | 62.5% | **100.0%** | **100.0%** | **PASS** | 43.1s |
| **MEAN (5 visits)** | — | **96.9%** | **100.0%** | **100.0%** | **79.9%** | **100.0%** | **100.0%** | **5/5** | **37.5s** |

### Highlights
- **100.0% Item Value Accuracy** across all 5 synthetic visits (zero false conflicts).
- **100.0% Anti-Hallucination Rate** (zero fabricated values on intentionally missing fields).
- **100.0% Photo Quality Accuracy** and **100.0% High-Priority Flag Recall** (catches outdated screw-fuse cabinets, electrical capacity limitations, suspected asbestos roofs, and missing service connection boxes / HAK).
- **5/5 Ready-for-Quote Match** (clean control passes; all hazard/conflict/missing-HAK visits blocked).
- **End-to-End Latency:** 30–51 seconds per full visit (concurrent photo triage + full transcript extraction + deterministic checklist mapping & rule evaluation).
