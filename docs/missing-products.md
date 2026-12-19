# Products waiting for a photo

All 51 products in the owner's list of 2026-12-17 are listed ([catalogue.md](catalogue.md)). These **21** had no photo in the owner's photo set, so they show the shared **placeholder pack** (`imageSource: "placeholder"`, `assets/products/placeholder/pack.webp`). The staff products page lists them under "Needs photo swap".

| Therapy area | Product | Composition | MRP |
|---|---|---|---|
| Cardiology | Irbepex-AM | Irbesartan 150 mg + Amlodipine 2.5 mg | ₹267 |
| Cardiology | Telmineo-CT | Telmisartan 40 mg + Chlorthalidone 12.5 mg | ₹330 |
| Ophthalmology | Caftop | Alcaftadine 0.25% w/v + Benzalkonium Chloride (preservative) 0.005% w/v | ₹263 |
| Ophthalmology | Oloage-KT | Olopatadine (as hydrochloride) 0.1% w/v + Ketorolac Tromethamine 0.4% w/v | ₹209 |
| Diabetology | Empamed 10 | Empagliflozin 10 mg | ₹165 |
| Diabetology | Empamed 25 | Empagliflozin 25 mg | ₹266 |
| Diabetology | Empamed L 10/5 | Empagliflozin 10 mg + Linagliptin 5 mg | ₹199 |
| Diabetology | Empamed L 25/5 | Empagliflozin 25 mg + Linagliptin 5 mg | ₹290 |
| Diabetology | Empamed M 12.5/500 | Empagliflozin 12.5 mg + Metformin 500 mg | ₹194 |
| Diabetology | Empamed M 12.5/850 | Empagliflozin 12.5 mg + Metformin 850 mg | ₹216 |
| Diabetology | Empamed S 25/100 | Empagliflozin 25 mg + Sitagliptin 100 mg | ₹410 |
| Diabetology | Linasure-2.5/500 | Linagliptin 2.5 mg + Metformin Hydrochloride 500 mg | ₹154 |
| Diabetology | Linasure-5 | Linagliptin 5 mg | ₹191 |
| Diabetology | Repage-2 | Repaglinide 2 mg | ₹285 |
| Diabetology | Vgnorm-0.2 | Voglibose 0.2 mg | ₹127 |
| Diabetology | Vgnorm 0.3 | Voglibose 0.3 mg | ₹154 |
| Diabetology | Vildage 50 | Vildagliptin 50 mg | ₹230 |
| Diabetology | Vildage-M 50/1000 | Vildagliptin 50 mg + Metformin Hydrochloride 1000 mg | ₹263 |
| Respiratory | Erdogem | Erdosteine 300 mg | ₹447 |
| Respiratory | Erdogem-AB | Erdosteine 300 mg + Acebrophylline 100 mg | ₹465 |
| Orthopaedics | Febuneo-40 | Febuxostat 40 mg | ₹240 |

## Also waiting

- **Caftop** and **Oloage-KT** were on their earlier photos (an unbranded pack and a Win2Age-printed pack) until 2026-12-19; the owner asked for only their own photos on the site, so both are on the placeholder pack (in the table above). The old photos stay in `assets/products/original/` for history.
- **Flagged rows** where the list and the pack photo disagree (Mucohelp, Qcerin-50, Sysnet Ultra, Qraft, Glyciwin-M1/M2, Dexmore-60, Irbepex-AM): see [catalogue.md](catalogue.md#flagged-rows-the-list-and-the-pack-photo-disagree). Each needs the owner's answer.
- **Manufacturers:** the owner's photos show only the front of each pack, so `manufacturer` is `null` for every product added on 2026-12-17.

## To swap a placeholder for the real photo

Send, per product:
1. Front, back and side photos of the pack on a white background, square (1000 × 1000 or larger).
2. The back panel must show **MRP and pack size** clearly; if it differs from the list, the MRP changes too ([change-an-mrp.md](dev/runbooks/change-an-mrp.md)).
3. Then staff upload them and point the product at them (`POST /api/admin/products/<slug>/photos`, then `PUT /api/admin/products/<slug>/images` with `imageSource: "aarvion"`), or a developer adds them to the seed; both are in [the swap-a-product-photo runbook](dev/runbooks/swap-a-product-photo.md). The product is already listed, so nothing else changes.

## Not used as stand-ins

Some Shilpex Pharmysis packs in the first Drive folder have the same molecules (Vglos-0.3 / Vgnorm, Glustar-1/2 / Glyciwin, Hicerin / Qcerin-50). They print another company's brand name, so they are **not** used.
