-- Project backlog imported 2026-10-08 from the user's "Maple Grove - Project Backlog" tracker
-- (tracker-1.html, 18 items). Adds the tracker's fields to projects: category,
-- DIY vs contractor, and a low-high cost estimate (separate from a project's budget).

ALTER TABLE projects ADD COLUMN category TEXT;
ALTER TABLE projects ADD COLUMN method TEXT CHECK (method IN ('diy','contractor'));
ALTER TABLE projects ADD COLUMN cost_low REAL;
ALTER TABLE projects ADD COLUMN cost_high REAL;

-- The user set the kitchen remodel budget at $100k.
UPDATE projects SET budget = 100000, category = 'Interior', method = 'contractor' WHERE name = 'Kitchen remodel';

INSERT INTO projects (name, category, method, cost_low, cost_high, status, notes) VALUES
 ('Garage door insulation', 'Exterior', 'diy', 40, 80, 'planning', 'Reflective foil-faced polystyrene kit (NASATEK/US Energy style). R-6–R-8 effective. Reflective side out for summer heat rejection. Check spring balance after install if opener strains under added panel weight.'),
 ('Window replacement — whole house', 'Exterior', 'contractor', 13800, 20700, 'planning', '24 openings, measurements pending. Master bed (3), Master bath (1 glass block), Breakfast (2), Living rm (3), Dining rm (3), Study (3), Entry (2), Gameroom (3), Max rm (1), Lily rm (3), Zoe rm (1). Budget vinyl range shown; mid-range vinyl (NT Window) runs $17.3–27.6K. Glass block bath window is separate specialty item, ~$400–700. DIY not recommended at this volume — full-frame flashing/weatherproofing risk.'),
 ('Gutter guards', 'Exterior', 'diy', 150, 500, 'planning', 'Mesh/foam insert style, DIY-friendly.'),
 ('Weatherstripping — exterior doors', 'Exterior', 'diy', 50, 150, 'planning', 'All exterior door sweeps/seals refresh.'),
 ('Weatherstripping — garage door', 'Exterior', 'diy', 30, 80, 'planning', 'Bottom seal + side/top seal kit.'),
 ('Fence staining/sealing', 'Exterior', 'diy', 100, 300, 'planning', 'Have Graco sprayer already. Stain/sealant material cost only.'),
 ('IKEA PAX closets (4x)', 'Interior', 'diy', 3900, 3900, 'planning', 'Master closet ~$1,800. Other 3 closets ~$700 each. Total $3,900.'),
 ('Ceiling fans (4x)', 'Interior', 'diy', 600, 1600, 'planning', '4 fans needed, rooms TBD. $150–400/fan typical mid-range, DIY install if existing wiring/box present.'),
 ('Pantry organization', 'Interior', 'diy', 300, 800, 'planning', 'Smaller-scale IKEA-style shelving/organization project.'),
 ('Fireplace surround — fill & paint', 'Interior', 'diy', 150, 400, 'planning', 'Cast stone/travertine surround, heavy vugs/pitting. Cement-based filler (SimpleSet or Akemi) near firebox opening, lightweight spackle fine elsewhere. Skim coat for smooth finish, sand, masonry bonding primer (Zinsser 123/Kilz Masonry), then masonry or high-heat paint (500°F+ rated) within a few inches of firebox opening. 2 filler coats — shrinkage reveals missed pits. Budget a weekend.'),
 ('Attic hatch insulation + weatherstrip', 'Interior', 'diy', 40, 100, 'planning', 'Common heat/AC leak point, cheap fix.'),
 ('Tankless water heater', 'Systems', 'contractor', 3000, 5500, 'planning', '~10-year horizon. Pair with water softener to protect against DFW hard water scale buildup.'),
 ('Whole-house surge protector', 'Systems', 'contractor', 200, 500, 'planning', 'Type 2, installed at panel. Protects home server stack, WLED/ESP32 controllers, Rachio, networking gear from routine grid transients (compressor cycling, utility switching), not just lightning strikes.'),
 ('Whole-house water filtration', 'Systems', 'contractor', 1000, 2500, 'planning', 'Carbon/sediment filtration for taste/chlorine. Often bundled combo unit with softener install.'),
 ('Attic insulation — spray foam conversion', 'Systems', 'contractor', 6000, 12000, 'planning', 'Existing blown-in is 23 years old, settled/degraded. Remove old + closed-cell spray foam at roof deck, converts to conditioned attic — big win if HVAC ductwork/equipment lives up there (likely for this era build). Get 2 contractor quotes. Alternative was remove+reblow cellulose (DIY, $1.5–3.5K) but spray foam chosen for bigger thermal envelope improvement.'),
 ('Water softener', 'Systems', 'contractor', 1500, 2500, 'planning', 'DFW water runs 8–12 grains/gal (moderately hard). Protects tankless heater + LG Studio appliances from scale. DIY parts-only run $700–1,200 but most contract the water line tie-in.'),
 ('Outdoor patio curtains', 'Outdoor', 'diy', 150, 400, 'planning', 'Ceiling-mounted track/rod on patio, weighted outdoor-rated curtain panels for wind resistance and shade/privacy.'),
 ('Interlocking deck tiles — patio concrete', 'Outdoor', 'diy', 900, 2100, 'planning', '~300 sq ft coverage over existing concrete slab. Composite/wood interlocking tiles typically run $3–7/sq ft.');
