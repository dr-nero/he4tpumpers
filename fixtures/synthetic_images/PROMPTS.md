# Synthetic Site Visit Images (Person 4)

The 48 starter images in `fixtures/reonic/images/` cover `blurry`, `glare_reflection`, `finger_or_obstruction`, and `cut_off`, but do **not** include `too_dark`, `overexposed`, heating nameplates, meter `2.8.0` feed-in displays, or power-of-attorney documents.

## Included Synthetic Test Photos

| File | Derived From | Quality / Hazard Ground Truth | Purpose |
|---|---|---|---|
| `boiler_room_too_dark.jpeg` | `Gemini_Generated_Image_3pcwxa3pcwxa3pcw.jpeg` | `qualityOk: false`, `qualityIssues: ["too_dark"]` | Tests `too_dark` quality detection (dim unlit basement boiler room). |
| `meter_overexposed.jpeg` | `Gemini_Generated_Image_r6syotr6syotr6sy.jpeg` | `qualityOk: false`, `qualityIssues: ["overexposed"]` | Tests `overexposed` quality detection (blown-out meter LCD & unreadable serial). |

## Optional AI-Generated Prompts (for Google AI Studio / Imagen)
If you want additional visual edge cases beyond exposure transforms:
1. **Heating nameplate (`02baa8c8-cfca-40e3-a872-f7e2c1b1221e`)**: *"Smartphone close-up of a metallic German boiler technical nameplate (Typenschild) riveted onto a white Viessmann Vitodens 200-W boiler casing: 'Nenn-Wärmeleistung: 19 kW', 'Baujahr: 2008', 'Herstell-Nr.: 7199541802341'. Natural basement lighting."*
2. **Meter 2.8.0 feed-in (`c7fb337b-54fe-4fa1-80a9-39bf2db2740b`)**: *"Crisp smartphone close-up of a modern German white digital bidirectional electricity meter showing OBIS '2.8.0' and '12480.3 kWh' with barcode and serial '1ISK0092741105' below LCD, glare-free."*
3. **Narrow basement stairs (`narrow_access_passage`)**: *"Smartphone photo looking down steep narrow German basement concrete stairs toward a 70 cm cellar door with a low concrete lintel beam and overhead pipes."*
