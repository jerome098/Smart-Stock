// Curated Philippine hardware equipment & construction supplies catalog +
// client-side hardware validation, category mapping, and SKU auto-generation.

export const HARDWARE_EQUIPMENT_CATALOG = [
    // Power Tools
    { baseName: 'Cordless Drill', size: '18', unit: 'volt', category: 'Power Tools', reorder: 4, keywords: ['barena', 'drill', 'electric drill'] },
    { baseName: 'Hammer Drill', size: '650', unit: 'watt', category: 'Power Tools', reorder: 4, keywords: ['barena', 'impact drill', 'rotary'] },
    { baseName: 'Angle Grinder', size: '4', unit: 'inch', category: 'Power Tools', reorder: 4, keywords: ['grinder', 'cutter'] },
    { baseName: 'Circular Saw', size: '7', unit: 'inch', category: 'Power Tools', reorder: 3, keywords: ['lagari', 'electric saw'] },
    { baseName: 'Jigsaw', size: '500', unit: 'watt', category: 'Power Tools', reorder: 3, keywords: ['lagari', 'saw'] },
    { baseName: 'Orbital Sander', size: '240', unit: 'watt', category: 'Power Tools', reorder: 3, keywords: ['sander', 'liha'] },
    { baseName: 'Inverter Welding Machine', size: '200', unit: 'watt', category: 'Power Tools', reorder: 2, keywords: ['welder', 'welding'] },
    { baseName: 'Heat Gun', size: '1800', unit: 'watt', category: 'Power Tools', reorder: 3, keywords: ['blower', 'hot air'] },
    { baseName: 'Soldering Iron', size: '60', unit: 'watt', category: 'Power Tools', reorder: 6, keywords: ['hinang', 'soldering'] },

    // Hand Tools
    { baseName: 'Claw Hammer', size: '16', unit: 'ounce', category: 'Hand Tools', reorder: 8, keywords: ['martilyo', 'hammer', 'pala-pako'] },
    { baseName: 'Rubber Mallet', size: '16', unit: 'ounce', category: 'Hand Tools', reorder: 6, keywords: ['maso', 'mallet'] },
    { baseName: 'Adjustable Wrench', size: '10', unit: 'inch', category: 'Hand Tools', reorder: 8, keywords: ['liyabe', 'wrench'] },
    { baseName: 'Pipe Wrench', size: '14', unit: 'inch', category: 'Plumbing', reorder: 6, keywords: ['liyabe de tubo', 'tubo', 'wrench'] },
    { baseName: 'Combination Pliers', size: '8', unit: 'inch', category: 'Hand Tools', reorder: 8, keywords: ['plais', 'pliers'] },
    { baseName: 'Long Nose Pliers', size: '6', unit: 'inch', category: 'Hand Tools', reorder: 8, keywords: ['plais', 'pliers'] },
    { baseName: 'Phillips Screwdriver', size: '6', unit: 'inch', category: 'Hand Tools', reorder: 10, keywords: ['destornilyador', 'distornilyador', 'screwdriver'] },
    { baseName: 'Flathead Screwdriver', size: '6', unit: 'inch', category: 'Hand Tools', reorder: 10, keywords: ['destornilyador', 'distornilyador', 'screwdriver'] },
    { baseName: 'Hand Saw', size: '18', unit: 'inch', category: 'Hand Tools', reorder: 6, keywords: ['lagari', 'saw'] },
    { baseName: 'Hacksaw Frame', size: '12', unit: 'inch', category: 'Hand Tools', reorder: 6, keywords: ['lagari sa bakal', 'hacksaw'] },
    { baseName: 'Hacksaw Blade', size: '12', unit: 'inch', category: 'Hand Tools', reorder: 20, keywords: ['talim ng lagari', 'blade'] },
    { baseName: 'Wood Chisel', size: '1', unit: 'inch', category: 'Hand Tools', reorder: 6, keywords: ['pait', 'chisel'] },
    { baseName: 'Steel Measuring Tape', size: '5', unit: 'meter', category: 'Hand Tools', reorder: 10, keywords: ['metro', 'tape measure'] },
    { baseName: 'Spirit Level Bar', size: '24', unit: 'inch', category: 'Hand Tools', reorder: 5, keywords: ['lebel', 'level'] },
    { baseName: 'Utility Cutter Knife', size: '1', unit: 'piece', category: 'Hand Tools', reorder: 12, keywords: ['cutter', 'kutsilyo'] },
    { baseName: 'Masonry Trowel', size: '7', unit: 'inch', category: 'Hand Tools', reorder: 8, keywords: ['paleta', 'trowel'] },
    { baseName: 'Putty Knife Scraper', size: '3', unit: 'inch', category: 'Painting Tools & Accessories', reorder: 10, keywords: ['paleta', 'scraper'] },
    { baseName: 'Round Point Shovel', size: '1', unit: 'piece', category: 'Hand Tools', reorder: 6, keywords: ['pala', 'shovel'] },
    { baseName: 'Crowbar Wrecking Bar', size: '24', unit: 'inch', category: 'Hand Tools', reorder: 5, keywords: ['bareta', 'crowbar'] },

    // Fasteners & Door Hardware
    { baseName: 'Common Wire Nails', size: '2', unit: 'inch', category: 'Fasteners', reorder: 25, keywords: ['pako', 'nails', 'nail'] },
    { baseName: 'Concrete Nails', size: '2', unit: 'inch', category: 'Fasteners', reorder: 20, keywords: ['pako sa semento', 'nails', 'nail'] },
    { baseName: 'Finishing Nails', size: '1 1/2', unit: 'inch', category: 'Fasteners', reorder: 20, keywords: ['pako', 'nails', 'nail'] },
    { baseName: 'Umbrella Roofing Nails', size: '2 1/2', unit: 'inch', category: 'Fasteners', reorder: 20, keywords: ['pako sa yero', 'roofing nail', 'nails', 'nail'] },
    { baseName: 'Masonry Nails', size: '2', unit: 'inch', category: 'Fasteners', reorder: 20, keywords: ['pako sa pader', 'nails', 'nail'] },
    { baseName: 'Box Nails', size: '2', unit: 'inch', category: 'Fasteners', reorder: 20, keywords: ['pako', 'nails', 'nail'] },
    { baseName: 'Brad Nails', size: '1', unit: 'inch', category: 'Fasteners', reorder: 20, keywords: ['pako', 'air nail', 'nails', 'nail'] },
    { baseName: 'Casing Nails', size: '2', unit: 'inch', category: 'Fasteners', reorder: 20, keywords: ['pako', 'wood trim', 'nails', 'nail'] },
    { baseName: 'Wood Screws', size: '1 1/2', unit: 'inch', category: 'Fasteners', reorder: 25, keywords: ['turnilyo', 'tornilyo', 'screws'] },
    { baseName: 'Black Drywall Screws', size: '1', unit: 'inch', category: 'Fasteners', reorder: 30, keywords: ['turnilyo', 'gypsum screw'] },
    { baseName: 'Tekscrew Roofing Screws', size: '2', unit: 'inch', category: 'Fasteners', reorder: 30, keywords: ['turnilyo sa yero', 'tekscrew'] },
    { baseName: 'Hex Bolt and Nut', size: '2', unit: 'inch', category: 'Fasteners', reorder: 25, keywords: ['perno', 'tuerca', 'bolt'] },
    { baseName: 'Plastic Tox Wall Anchor', size: '1', unit: 'box', category: 'Fasteners', reorder: 12, keywords: ['tox', 'anchor'] },
    { baseName: 'Blind Rivets', size: '1/8', unit: 'inch', category: 'Fasteners', reorder: 15, keywords: ['rivet', 'rebit'] },
    { baseName: 'Heavy Duty Padlock', size: '50', unit: 'millimeter', category: 'Hand Tools', reorder: 8, keywords: ['kandado', 'lock'] },
    { baseName: 'Stainless Door Hinge', size: '4', unit: 'inch', category: 'Hand Tools', reorder: 10, keywords: ['bisagra', 'hinge'] },
    { baseName: 'Cylindrical Doorknob Lockset', size: '1', unit: 'set', category: 'Hand Tools', reorder: 6, keywords: ['seradura', 'doorknob'] },

    // Electrical & Lighting
    { baseName: 'THHN Stranded Wire', size: '12', unit: 'gauge', category: 'Electrical Supplies', reorder: 20, keywords: ['kawad', 'wire', 'kable'] },
    { baseName: 'Flat Cord Twin Wire', size: '16', unit: 'gauge', category: 'Electrical Supplies', reorder: 15, keywords: ['kawad', 'cord'] },
    { baseName: 'LED Bulb Daylight', size: '12', unit: 'watt', category: 'Electrical Supplies', reorder: 15, keywords: ['bombilya', 'bumbilya', 'ilaw'] },
    { baseName: 'Wall Convenience Outlet', size: '1', unit: 'piece', category: 'Electrical Supplies', reorder: 12, keywords: ['saksakan', 'outlet'] },
    { baseName: 'Single Pole Wall Switch', size: '1', unit: 'piece', category: 'Electrical Supplies', reorder: 12, keywords: ['suwits', 'switch'] },
    { baseName: 'Circuit Breaker Plug-in', size: '20', unit: 'piece', category: 'Electrical Supplies', reorder: 8, keywords: ['breaker', 'kuryente'] },
    { baseName: 'PVC Electrical Conduit Pipe', size: '1/2', unit: 'inch', category: 'Electrical Supplies', reorder: 15, keywords: ['tubo ng kuryente', 'conduit'] },
    { baseName: 'Electrical Tape', size: '1', unit: 'roll', category: 'Electrical Supplies', reorder: 20, keywords: ['tape', 'insulation'] },
    { baseName: 'PVC Utility Junction Box', size: '1', unit: 'piece', category: 'Electrical Supplies', reorder: 15, keywords: ['junction box', 'utility box'] },

    // Plumbing
    { baseName: 'Blue PVC Water Pipe', size: '1/2', unit: 'inch', category: 'Plumbing', reorder: 15, keywords: ['tubo', 'pvc pipe'] },
    { baseName: 'Sanitary Orange PVC Pipe', size: '4', unit: 'inch', category: 'Plumbing', reorder: 10, keywords: ['tubo', 'sanitary pipe'] },
    { baseName: 'PVC Elbow 90 Degrees', size: '1/2', unit: 'inch', category: 'Plumbing', reorder: 20, keywords: ['siko', 'elbow'] },
    { baseName: 'PVC Tee Fitting', size: '1/2', unit: 'inch', category: 'Plumbing', reorder: 20, keywords: ['tee', 'fitting'] },
    { baseName: 'PVC Coupling', size: '1/2', unit: 'inch', category: 'Plumbing', reorder: 20, keywords: ['kabo', 'coupling'] },
    { baseName: 'Brass Hose Bibb Faucet', size: '1/2', unit: 'inch', category: 'Plumbing', reorder: 10, keywords: ['gripo', 'faucet'] },
    { baseName: 'PVC Ball Valve', size: '1/2', unit: 'inch', category: 'Plumbing', reorder: 10, keywords: ['balbula', 'valve'] },
    { baseName: 'Stainless Angle Valve', size: '1/2', unit: 'inch', category: 'Plumbing', reorder: 10, keywords: ['balbula', 'angle valve'] },
    { baseName: 'PTFE Teflon Thread Tape', size: '1/2', unit: 'inch', category: 'Plumbing', reorder: 25, keywords: ['teflon', 'tape'] },
    { baseName: 'PVC Solvent Cement', size: '400', unit: 'milliliter', category: 'Plumbing', reorder: 10, keywords: ['neltex', 'pandikit sa tubo'] },

    // Paints, Coatings & Painting Tools
    { baseName: 'Flat Latex Paint White', size: '4', unit: 'liter', category: 'Latex & Masonry Paints', reorder: 8, keywords: ['pintura', 'boysen', 'latex'] },
    { baseName: 'Semi-Gloss Latex Paint White', size: '4', unit: 'liter', category: 'Latex & Masonry Paints', reorder: 8, keywords: ['pintura', 'latex'] },
    { baseName: 'Quick Drying Enamel QDE White', size: '4', unit: 'liter', category: 'Enamel Paints', reorder: 8, keywords: ['pintura', 'qde', 'enamel'] },
    { baseName: 'Red Oxide Metal Primer', size: '4', unit: 'liter', category: 'Primers & Sealers', reorder: 6, keywords: ['primer', 'kalawang'] },
    { baseName: 'Acrylic Roof Paint', size: '4', unit: 'liter', category: 'Roofing Paints', reorder: 6, keywords: ['pintura sa bubong', 'roofgard', 'rain or shine'] },
    { baseName: 'Paint Thinner Solvent', size: '1', unit: 'liter', category: 'Thinners & Reducers', reorder: 12, keywords: ['thinner', 'lacquer thinner'] },
    { baseName: 'Acrylic Spray Paint Black', size: '400', unit: 'milliliter', category: 'Spray Paints', reorder: 12, keywords: ['bosny', 'spray paint'] },
    { baseName: 'Clear Gloss Wood Varnish', size: '1', unit: 'liter', category: 'Automotive & Wood Finishes', reorder: 8, keywords: ['barnis', 'varnish'] },
    { baseName: 'Paint Brush', size: '2', unit: 'inch', category: 'Painting Tools & Accessories', reorder: 15, keywords: ['brotsa', 'brush'] },
    { baseName: 'Paint Roller with Tray', size: '7', unit: 'inch', category: 'Painting Tools & Accessories', reorder: 10, keywords: ['roller', 'pintura'] },

    // Abrasives, Tapes & Sealants
    { baseName: 'Masking Tape', size: '1', unit: 'inch', category: 'Abrasives & Tapes', reorder: 15, keywords: ['tape', 'masking'] },
    { baseName: 'Waterproof Sandpaper Liha', size: '1', unit: 'sheet', category: 'Abrasives & Tapes', reorder: 25, keywords: ['liha', 'sandpaper'] },
    { baseName: 'Metal Cutting Disc', size: '4', unit: 'inch', category: 'Abrasives & Tapes', reorder: 20, keywords: ['cutting disc', 'grinder disc'] },
    { baseName: 'Elastomeric Roof Sealant', size: '1', unit: 'liter', category: 'Putty, Skim Coat & Waterproofing', reorder: 10, keywords: ['vulcaseal', 'sealant', 'tapal'] },
    { baseName: 'All-Purpose Structural Epoxy', size: '1', unit: 'liter', category: 'Putty, Skim Coat & Waterproofing', reorder: 8, keywords: ['pioneer', 'epoxy', 'pandikit'] },
    { baseName: 'Silicone Glass Sealant', size: '300', unit: 'milliliter', category: 'Putty, Skim Coat & Waterproofing', reorder: 10, keywords: ['silicone', 'caulk'] },

    // Building Materials & Safety
    { baseName: 'Portland Cement', size: '40', unit: 'kilogram', category: 'Building Materials', reorder: 20, keywords: ['semento', 'cement'] },
    { baseName: 'Masonry Skim Coat', size: '20', unit: 'kilogram', category: 'Putty, Skim Coat & Waterproofing', reorder: 12, keywords: ['skimcoat', 'masilya'] },
    { baseName: 'Plexibond Cementitious Waterproofing', size: '4', unit: 'liter', category: 'Putty, Skim Coat & Waterproofing', reorder: 6, keywords: ['waterproofing', 'plexibond'] },
    { baseName: 'Tile Adhesive', size: '25', unit: 'kilogram', category: 'Tile & Construction Hardware', reorder: 12, keywords: ['pandikit sa tiles', 'tile'] },
    { baseName: 'Tile Grout White', size: '2', unit: 'kilogram', category: 'Tile & Construction Hardware', reorder: 12, keywords: ['grout', 'tiles'] },
    { baseName: 'Marine Plywood', size: '1/2', unit: 'inch', category: 'Building Materials', reorder: 10, keywords: ['kahoy', 'plywood'] },
    { baseName: 'Fiber Cement Board Hardiflex', size: '1', unit: 'sheet', category: 'Building Materials', reorder: 10, keywords: ['hardiflex', 'ceiling'] },
    { baseName: 'Deformed Steel Rebar', size: '10', unit: 'millimeter', category: 'Building Materials', reorder: 20, keywords: ['bakal', 'kabilya', 'rebar'] },
    { baseName: 'Corrugated GI Roofing Sheet', size: '8', unit: 'foot', category: 'Building Materials', reorder: 10, keywords: ['yero', 'bubong'] },
    { baseName: 'Safety Hard Hat Helmet', size: '1', unit: 'piece', category: 'Hand Tools', reorder: 6, keywords: ['helmet', 'safety'] },
    { baseName: 'Rubber Palm Work Gloves', size: '1', unit: 'piece', category: 'Hand Tools', reorder: 15, keywords: ['gwantes', 'gloves', 'safety'] },
    { baseName: 'Clear Safety Goggles', size: '1', unit: 'piece', category: 'Hand Tools', reorder: 10, keywords: ['salamin', 'goggles', 'safety'] },
];

const NON_HARDWARE_REGEX = /\b(burger|hamburger|cheeseburger|pizza|pasta|spaghetti|fried\s*chicken|chickenjoy|adobo|sinigang|sisig|lechon|hotdog|sandwich|french\s*fries|noodles|ramen|pancit|sushi|taco|burrito|steak|tilapia|bangus|salmon|shrimp|bigas|kanin|tinapay|cupcake|cookies?|donut|doughnut|chocolate|candy|ice\s*cream|milk\s*tea|milktea|boba|latte|cappuccino|espresso|soda|coke|pepsi|sprite|beer|whiskey|vodka|banana|mango|strawberry|watermelon|cabbage|potato|tomato|onion|garlic|yogurt|cereal|oatmeal|biscuit|t-?shirt|blouse|skirt|jeans|trousers|underwear|pajama|hoodie|sweater|cardigan|sneakers|high\s*heels|handbag|purse|necklace|bracelet|earrings|lipstick|mascara|eyeliner|perfume|cologne|shampoo|conditioner|body\s*wash|lotion|sunscreen|toothpaste|toothbrush|deodorant|diaper|paracetamol|antibiotic|vitamin|iphone|ipad|macbook|airpods|samsung\s*galaxy|smartphone|cellphone|laptop|playstation|xbox|nintendo|earbuds|netflix|teddy\s*bear|barbie|lego|stuffed\s*toy|pokemon|basketball|volleyball|soccer\s*ball|dog\s*food|cat\s*food|pet\s*food|puppy|kitten|bedsheet|mattress|pillow)\b/i;

const HARDWARE_KEYWORD_REGEX = /\b(pako|nails?|turnilyo|tornilyo|screws?|bolts?|perno|nuts?|tuerca|washers?|rivets?|staples?|anchors?|tox|dowels?|hinges?|bisagra|padlocks?|kandado|locks?|locksets?|doorknobs?|latches?|hasps?|casters?|brackets?|hooks?|chains?|kadena|ropes?|lubid|twine|pisi|clamps?|springs?|pulleys?|hammers?|martilyo|mallets?|maso|wrench|wrenches|liyabe|spanners?|pliers?|plais|screwdrivers?|destornilyador|distornilyador|chisels?|pait|saws?|lagari|hacksaws?|axes?|palakol|bolo|shovels?|pala|spades?|hoes?|asarol|rakes?|kalaykay|crowbars?|bareta|trowels?|paleta|scrapers?|cutters?|knives|knife|snips?|crimpers?|strippers?|vises?|files?|kikil|planes?|katam|allen|sockets?|ratchets?|riveters?|caulking|drills?|barena|bareno|grinders?|sanders?|polishers?|jigsaws?|planers?|routers?|welders?|welding|soldering|compressors?|generators?|blowers?|discs?|blades?|chucks?|wires?|kawad|alambre|cables?|kable|thhn|cords?|pdx|outlets?|saksakan|switches|switch|suwits|breakers?|fuses?|plugs?|receptacles?|conduits?|moldings?|testers?|multimeters?|bulbs?|bombilya|bumbilya|leds?|lamps?|ilaw|fluorescent|floodlights?|spotlights?|downlights?|flashlights?|ballasts?|pipes?|tubo|pvc|upvc|cpvc|ppr|hdpe|faucets?|gripo|valves?|balbula|elbows?|siko|tees?|couplings?|kabo|reducers?|adapters?|unions?|nipples?|bushings?|flanges?|traps?|drains?|strainers?|hoses?|bibbs?|showers?|bidets?|sinks?|toilets?|cisterns?|teflon|neltex|pumps?|submersible|paints?|pintura|latex|enamel|qde|acrylic|elastomeric|primers?|sealers?|varnish|lacquer|stains?|polyurethane|epoxy|thinners?|solvents?|turpentine|tinting|acricolor|roofgard|bosny|boysen|davies|island|plexibond|permaplast|konstrukt|aquapoxy|flatwall|topcoat|brushes|brush|brotsa|rollers?|trays?|tapes?|gasa|sandpaper|liha|abrasives?|grit|emery|panghasa|glues?|pandikit|kola|rugby|silicone|sealants?|vulcaseal|elastoseal|caulk|pioneer|cement|semento|portland|sand|buhangin|gravel|graba|hollow\s*blocks?|chb|bricks?|concrete|mortar|grout|skim\s*coat|skimcoat|putty|masilya|gypsum|hardiflex|ficem|plywood|phenolic|plyboard|mdf|lawanit|lumber|kahoy|purlins?|furring|rebar|bakal|asero|steel|yero|corrugated|roofing|gutters?|flashing|tarpaulin|mesh|tiles?|granite|marble|glass|salamin|waterproofing|solignum|measuring|metro|rulers?|calipers?|vernier|levels?|iskwala|gauges?|gloves?|gwantes|safety|goggles|helmets?|respirators?|masks?|vests?|harness|earplugs?|lubricants?|wd-?40|grease|grasa|oil|langis|buckets?|timba|balde|wheelbarrows?|kariton|ladders?|hagdan|scaffold|hardware|tools?|equipment|fittings?)\b/i;

const TAGALOG_TO_ENGLISH = {
    pako: 'nail',
    turnilyo: 'screw',
    tornilyo: 'screw',
    perno: 'bolt',
    tuerca: 'nut',
    martilyo: 'hammer',
    lagari: 'saw',
    barena: 'drill',
    bareno: 'drill',
    destornilyador: 'screwdriver',
    distornilyador: 'screwdriver',
    liyabe: 'wrench',
    maso: 'mallet',
    palakol: 'axe',
    pala: 'shovel',
    kalaykay: 'rake',
    tubo: 'pipe',
    gripo: 'faucet',
    balbula: 'valve',
    siko: 'elbow',
    kawad: 'wire',
    alambre: 'wire',
    kable: 'cable',
    saksakan: 'outlet',
    suwits: 'switch',
    bombilya: 'bulb',
    bumbilya: 'bulb',
    ilaw: 'light',
    pintura: 'paint',
    brotsa: 'brush',
    liha: 'sandpaper',
    pandikit: 'glue',
    semento: 'cement',
    kahoy: 'wood',
    bakal: 'steel',
    yero: 'sheet',
    kandado: 'padlock',
    bisagra: 'hinge',
    lubid: 'rope',
    masilya: 'putty',
    plais: 'pliers',
    bareta: 'crowbar',
    paleta: 'trowel',
};

function normalizeText(value) {
    return String(value ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function stripSizeToken(value) {
    return normalizeText(value)
        .replace(/\s+\d+(?:\s+\d+\/\d+|\/\d+)?\s*(?:oz|in|inch|mm|cm|m|ft|kg|g|l|ml|gal|v|w|awg|pc|pcs|rl|sht|bx|sck|set|btl|can|bag|pk)?$/i, '')
        .trim();
}

function stripDisplaySizeToken(value) {
    return String(value ?? '')
        .trim()
        .replace(/\s+\d+(?:\s+\d+\/\d+|\/\d+)?\s*(?:oz|in|inch|mm|cm|m|ft|kg|g|l|ml|gal|v|w|awg|pc|pcs|rl|sht|bx|sck|set|btl|can|bag|pk)\b$/i, '')
        .trim();
}

/**
 * Instant client-side check for whether the typed product name is valid hardware
 * equipment or matches an existing catalogue item.
 */
export function checkLocalHardware(rawName, existingProducts = []) {
    const trimmed = String(rawName ?? '').trim();
    if (trimmed.length < 2) {
        return { status: 'idle', isHardware: true, message: '' };
    }

    const norm = normalizeText(trimmed);
    const letters = norm.replace(/[^a-z]/g, '');
    if (letters.length < 2 || (letters.length >= 5 && !/[aeiouy]/i.test(letters)) || /^(asdf|qwer|zxcv|hjkl|aaaa|xxxx)/i.test(letters)) {
        return {
            status: 'invalid',
            isHardware: false,
            message: 'Invalid product name.',
        };
    }

    // Any existing non-defect product in the store is always valid.
    const matchesExisting = existingProducts.some((p) => {
        if (p?.is_defect) return false;
        const pNorm = normalizeText(p.name);
        const pBase = stripSizeToken(p.name);
        return pNorm === norm || (pBase.length >= 3 && (pBase === norm || norm.startsWith(`${pBase} `)));
    });
    if (matchesExisting) {
        return { status: 'valid', isHardware: true, message: '' };
    }

    const matchesCatalog = HARDWARE_EQUIPMENT_CATALOG.some((item) => {
        const cNorm = normalizeText(item.baseName);
        return cNorm === norm || norm.includes(cNorm) || cNorm.includes(norm);
    });
    if (matchesCatalog) {
        return { status: 'valid', isHardware: true, message: '' };
    }

    const hasHardwareWord = HARDWARE_KEYWORD_REGEX.test(trimmed);
    if (NON_HARDWARE_REGEX.test(trimmed) && !hasHardwareWord) {
        return {
            status: 'invalid',
            isHardware: false,
            message: 'Invalid product name.',
        };
    }

    if (hasHardwareWord) {
        return { status: 'valid', isHardware: true, message: '' };
    }

    return { status: 'pending', isHardware: true, message: '' };
}

/**
 * Match any suggested/canonical category name + product keywords onto the
 * store's actual category list (supports both 7-category and 13-category SPRJ datasets).
 */
export function resolveBestStoreCategory(candidateCategory, productName, availableCategories = []) {
    const cleanCats = availableCategories.filter((c) => c && c.toLowerCase() !== 'uncategorized');
    if (cleanCats.length === 0) return '';

    const rawCand = String(candidateCategory ?? '').trim();
    if (rawCand) {
        const exact = cleanCats.find((c) => c.toLowerCase() === rawCand.toLowerCase());
        if (exact) return exact;
    }

    const haystack = `${productName ?? ''} ${rawCand}`.toLowerCase();
    const rules = [
        { re: /\b(spray\s*paint|bosny|aerosol)\b/, targets: ['Spray Paints', 'Paints & Coatings', 'Painting'] },
        { re: /\b(roof|roofgard|rain\s*or\s*shine|sun\s*&\s*rain)\b/, targets: ['Roofing Paints', 'Paints & Coatings', 'Building Materials'] },
        { re: /\b(thinner|reducer|solvent|turpentine)\b/, targets: ['Thinners & Reducers', 'Paints & Coatings', 'Painting'] },
        { re: /\b(tinting|acricolor|acri-color|tint)\b/, targets: ['Tinting Colors', 'Paints & Coatings', 'Painting'] },
        { re: /\b(primer|sealer|red\s*oxide|flatwall)\b/, targets: ['Primers & Sealers', 'Paints & Coatings', 'Painting'] },
        { re: /\b(enamel|qde)\b/, targets: ['Enamel Paints', 'Paints & Coatings', 'Painting'] },
        { re: /\b(varnish|lacquer|wood\s*stain|automotive|polyurethane|topcoat)\b/, targets: ['Automotive & Wood Finishes', 'Paints & Coatings', 'Painting'] },
        { re: /\b(putty|masilya|skim\s*coat|skimcoat|waterproof|plexibond|permaplast|vulcaseal|elastoseal|sealant|epoxy|caulk)\b/, targets: ['Putty, Skim Coat & Waterproofing', 'Adhesives', 'Building Materials', 'Paints & Coatings'] },
        { re: /\b(brush|brotsa|roller|tray|scraper|painting)\b/, targets: ['Painting Tools & Accessories', 'Paints & Coatings', 'Painting', 'Hand Tools'] },
        { re: /\b(latex|masonry\s*paint|paint|pintura|elastomeric)\b/, targets: ['Latex & Masonry Paints', 'Paints & Coatings', 'Painting', 'Enamel Paints'] },
        { re: /\b(tape|sandpaper|liha|abrasive|disc|grit|gasa|teflon)\b/, targets: ['Abrasives & Tapes', 'Hand Tools', 'Plumbing', 'Painting Tools & Accessories'] },
        { re: /\b(wire|kawad|cable|thhn|cord|outlet|saksakan|switch|suwits|breaker|bulb|bombilya|bumbilya|led|lamp|ilaw|plug|socket|receptacle|conduit|junction|electrical|lighting)\b/, targets: ['Electrical', 'Electrical Supplies', 'Lighting', 'Electronics'] },
        { re: /\b(drill|barena|grinder|sander|jigsaw|circular\s*saw|welder|welding|soldering|compressor|blower|heat\s*gun|power\s*tool)\b/, targets: ['Power Tools', 'Tile & Construction Hardware', 'Hand Tools'] },
        { re: /\b(nail|pako|screw|turnilyo|tornilyo|bolt|perno|nut|washer|rivet|staple|anchor|tox|fastener)\b/, targets: ['Fasteners', 'Tile & Construction Hardware', 'Building Materials'] },
        { re: /\b(pipe|tubo|pvc|faucet|gripo|valve|balbula|elbow|siko|coupling|tee|hose|drain|shower|bidet|sink|toilet|plumbing|pump)\b/, targets: ['Plumbing', 'Tile & Construction Hardware', 'Building Materials'] },
        { re: /\b(cement|semento|sand|buhangin|gravel|lumber|kahoy|plywood|rebar|bakal|steel|yero|roofing|hollow|block|tile|grout|gypsum|hardiflex|building)\b/, targets: ['Building Materials', 'Tile & Construction Hardware', 'Lumber', 'Putty, Skim Coat & Waterproofing'] },
        { re: /\b(hammer|martilyo|mallet|wrench|liyabe|pliers|plais|screwdriver|destornilyador|distornilyador|chisel|saw|lagari|shovel|pala|crowbar|trowel|clamp|cutter|knife|padlock|kandado|hinge|bisagra|lock|measure|measuring|level|glove|helmet|goggles|safety|hand\s*tool)\b/, targets: ['Hand Tools', 'Measuring', 'Safety', 'Tile & Construction Hardware'] },
    ];

    for (const rule of rules) {
        if (rule.re.test(haystack)) {
            for (const target of rule.targets) {
                const found = cleanCats.find((c) => c.toLowerCase() === target.toLowerCase());
                if (found) return found;
            }
        }
    }

    if (rawCand) {
        const words = rawCand.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
        const partial = cleanCats.find((c) => words.some((w) => c.toLowerCase().includes(w)));
        if (partial) return partial;
    }

    return '';
}

/**
 * Deterministic client-side SKU generator mirroring SkuGenerator.php so the
 * SKU field auto-fills immediately on keystroke/selection.
 */
export function buildClientSku(baseName, specValue = '', unitSuffix = '', existingSkus = [], ignoreProductId = null) {
    const cleanBase = String(baseName ?? '').trim();
    if (!cleanBase) return '';

    const words = normalizeText(cleanBase)
        .split(' ')
        .filter(Boolean)
        .map((w) => TAGALOG_TO_ENGLISH[w] || w);

    const segments = [];
    for (const word of words) {
        for (const sub of word.split(' ')) {
            const chunk = sub.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 3);
            if (chunk) segments.push(chunk);
            if (segments.length >= 2) break;
        }
        if (segments.length >= 2) break;
    }

    const prefix = segments.join('-') || 'ITM';
    const cleanSpec = String(specValue ?? '').replace(/[^0-9/ ]/g, '').trim().replace(/(\d+)\s+(\d+\/\d+)/, '$1-$2').replace(/\s+/g, '');
    const specPart = cleanSpec ? `${cleanSpec}${unitSuffix || ''}` : '';
    const baseSku = specPart ? `${prefix}-${specPart}` : prefix;

    const taken = new Set(
        existingSkus
            .filter((p) => !ignoreProductId || String(p.id) !== String(ignoreProductId))
            .map((p) => String(p.sku ?? p ?? '').trim().toLowerCase())
            .filter(Boolean),
    );

    let candidate = baseSku;
    let suffix = 2;
    while (taken.has(candidate.toLowerCase())) {
        candidate = `${baseSku}-${suffix}`;
        suffix += 1;
    }
    return candidate;
}

/**
 * Build combined autocomplete suggestions:
 * 1) Existing non-defect products in inventory (prioritized so admin sees what's already in Products)
 * 2) Curated hardware equipment catalog items not yet in inventory
 */
export function buildProductAutocomplete(query, existingProducts = [], unitOptions = [], maxItems = 8) {
    const q = normalizeText(query);
    if (!q) {
        return [];
    }
    const nonDefect = existingProducts.filter((p) => !p.is_defect);
    const unitMap = new Map(unitOptions.map((u) => [u.value, u.suffix]));

    const existingHits = [];
    const seenBaseNames = new Set();
    for (const product of nonDefect) {
        const pName = String(product.name ?? '');
        const cleanLabel = stripDisplaySizeToken(pName) || pName;
        const baseNorm = normalizeText(cleanLabel);
        if (!baseNorm || seenBaseNames.has(baseNorm)) continue;

        const pNorm = normalizeText(pName);
        const skuNorm = normalizeText(product.sku);
        const catNorm = normalizeText(product.category);

        let score = 0;
        if (baseNorm === q || pNorm === q) score = 120;
        else if (baseNorm.startsWith(q)) score = 100;
        else if (baseNorm.includes(q)) score = 80;
        else if (skuNorm.includes(q)) score = 70;
        else if (catNorm.includes(q)) score = 45;

        if (score > 0) {
            seenBaseNames.add(baseNorm);
            existingHits.push({ source: 'existing', score, product, label: cleanLabel });
        }
    }

    existingHits.sort((a, b) => b.score - a.score);

    const catalogHits = [];

    for (const item of HARDWARE_EQUIPMENT_CATALOG) {
        const baseNorm = normalizeText(item.baseName);
        if (seenBaseNames.has(baseNorm)) continue;

        const kwMatch = (item.keywords || []).some((kw) => normalizeText(kw).includes(q) || q.includes(normalizeText(kw)));
        let score = 0;
        if (baseNorm === q) score = 95;
        else if (baseNorm.startsWith(q)) score = 85;
        else if (baseNorm.includes(q)) score = 72;
        else if (kwMatch) score = 68;
        else if (normalizeText(item.category).includes(q)) score = 40;

        if (score > 0) {
            seenBaseNames.add(baseNorm);
            catalogHits.push({ source: 'catalog', score, item, label: item.baseName, displaySpec: '' });
        }
    }

    catalogHits.sort((a, b) => b.score - a.score);

    const topExisting = existingHits.slice(0, 5);
    const remainingSlots = Math.max(2, maxItems - topExisting.length);
    const topCatalog = catalogHits.slice(0, remainingSlots);

    return [...topExisting, ...topCatalog].slice(0, maxItems);
}
