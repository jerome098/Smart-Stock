<?php

namespace App\Services;

use App\Models\Product;

/**
 * Validates that a product belongs to hardware equipment / construction supplies
 * and derives deterministic fallback suggestions (category, unit, size, reorder
 * threshold) mapped against the store's configured categories.
 */
class HardwareValidator
{
    /** @var list<array<string,mixed>>|null */
    protected static ?array $datasetProducts = null;

    /** Allowed receiving unit keys matching StockIn.jsx RECEIVING_UNIT_OPTIONS. */
    public const ALLOWED_UNITS = [
        'piece', 'inch', 'millimeter', 'centimeter', 'meter', 'foot',
        'kilogram', 'gram', 'ounce', 'liter', 'milliliter', 'gallon',
        'volt', 'watt', 'gauge', 'box', 'sack', 'bag', 'pack', 'set',
        'roll', 'bundle', 'can', 'bottle', 'tube', 'sheet',
    ];

    /** Unit suffixes used when composing SKUs (e.g. "18" + "volt" => "18V"). */
    public const UNIT_SUFFIXES = [
        'piece' => 'pc',
        'inch' => 'in',
        'millimeter' => 'mm',
        'centimeter' => 'cm',
        'meter' => 'm',
        'foot' => 'ft',
        'kilogram' => 'kg',
        'gram' => 'g',
        'ounce' => 'oz',
        'liter' => 'L',
        'milliliter' => 'mL',
        'gallon' => 'gal',
        'volt' => 'V',
        'watt' => 'W',
        'gauge' => 'AWG',
        'box' => 'bx',
        'sack' => 'sck',
        'bag' => 'bag',
        'pack' => 'pk',
        'set' => 'set',
        'roll' => 'rl',
        'bundle' => 'bdl',
        'can' => 'can',
        'bottle' => 'btl',
        'tube' => 'tb',
        'sheet' => 'sht',
    ];

    /**
     * Explicit non-hardware terms (food, drinks, apparel, cosmetics, gadgets,
     * toys, pets, groceries) that must never enter a hardware inventory.
     *
     * @var list<string>
     */
    private const NON_HARDWARE_TERMS = [
        // Food & beverages
        'burger', 'hamburger', 'cheeseburger', 'pizza', 'pasta', 'spaghetti',
        'fried chicken', 'chickenjoy', 'adobo', 'sinigang', 'sisig', 'lechon',
        'hotdog', 'sandwich', 'fries', 'french fries', 'noodles', 'ramen',
        'pancit', 'sushi', 'taco', 'burrito', 'steak', 'pork', 'beef',
        'tilapia', 'bangus', 'salmon', 'shrimp', 'rice', 'bigas', 'kanin',
        'bread', 'tinapay', 'cake', 'cupcake', 'cookie', 'cookies', 'donut',
        'doughnut', 'chocolate', 'candy', 'ice cream', 'milk tea', 'milktea',
        'boba', 'coffee', 'latte', 'cappuccino', 'espresso', 'juice', 'soda',
        'cola', 'coke', 'pepsi', 'sprite', 'beer', 'whiskey', 'vodka', 'wine',
        'banana', 'mango', 'strawberry', 'orange fruit', 'grapes', 'watermelon',
        'vegetable', 'cabbage', 'potato', 'tomato', 'onion', 'garlic', 'egg',
        'milk', 'cheese', 'butter', 'yogurt', 'cereal', 'oatmeal', 'snack',
        'chips', 'biscuit',
        // Clothing, shoes & fashion
        't-shirt', 'tshirt', 'shirt', 'blouse', 'dress', 'skirt', 'jeans',
        'trousers', 'shorts', 'underwear', 'bra', 'briefs', 'pajama', 'hoodie',
        'sweater', 'cardigan', 'sneakers', 'sandals', 'slippers', 'high heels',
        'handbag', 'purse', 'wallet', 'necklace', 'bracelet', 'earrings',
        'sunglasses',
        // Cosmetics, personal care & medicine
        'lipstick', 'mascara', 'eyeliner', 'foundation makeup', 'blush',
        'perfume', 'cologne', 'shampoo', 'conditioner', 'body wash', 'lotion',
        'sunscreen', 'toothpaste', 'toothbrush', 'deodorant', 'diaper',
        'napkin', 'paracetamol', 'antibiotic', 'vitamin', 'medicine', 'capsule',
        'syrup',
        // Consumer gadgets, gaming & entertainment
        'iphone', 'ipad', 'macbook', 'airpods', 'samsung galaxy', 'smartphone',
        'cellphone', 'laptop', 'playstation', 'xbox', 'nintendo', 'gameboy',
        'gaming mouse', 'mechanical keyboard', 'headset', 'earbuds', 'netflix',
        // Toys, pets, school/office unrelated items
        'teddy bear', 'barbie', 'lego', 'doll', 'stuffed toy', 'pokemon',
        'basketball', 'volleyball', 'football', 'soccer ball', 'badminton',
        'dog food', 'cat food', 'pet food', 'kitty litter', 'aquarium fish',
        'puppy', 'kitten', 'novel', 'textbook', 'pillow', 'mattress', 'bedsheet',
        'blanket',
    ];

    /**
     * Broad hardware, tools, construction, electrical, plumbing, paint & PPE patterns.
     *
     * @var list<string>
     */
    private const HARDWARE_PATTERNS = [
        // Fasteners & hardware fittings
        'nail', 'nails', 'pako', 'screw', 'screws', 'turnilyo', 'tornilyo',
        'bolt', 'bolts', 'perno', 'nut', 'nuts', 'tuerca', 'washer', 'rivet',
        'staple', 'anchor', 'tox', 'dowel', 'hinge', 'bisagra', 'padlock',
        'kandado', 'lock', 'lockset', 'doorknob', 'knob', 'latch', 'hasp',
        'barrel bolt', 'deadbolt', 'caster', 'bracket', 'hook', 'chain',
        'kadena', 'rope', 'lubid', 'twine', 'pisi', 'cable tie', 'clamp',
        'hose clamp', 'spring', 'pulley', 'turnbuckle', 'shackle', 'eye bolt',
        // Hand tools
        'hammer', 'martilyo', 'mallet', 'maso', 'wrench', 'liyabe', 'spanner',
        'pliers', 'plier', 'plais', 'screwdriver', 'destornilyador',
        'distornilyador', 'chisel', 'pait', 'saw', 'lagari', 'hacksaw',
        'hand saw', 'coping saw', 'axe', 'palakol', 'hatchet', 'bolo',
        'shovel', 'pala', 'spade', 'hoe', 'asarol', 'rake', 'kalaykay',
        'crowbar', 'bareta', 'pry bar', 'trowel', 'paleta', 'float',
        'putty knife', 'scraper', 'cutter', 'utility knife', 'tin snip',
        'aviation snip', 'bolt cutter', 'pipe cutter', 'crimper', 'stripper',
        'vise', 'anvil', 'file', 'rasp', 'kikil', 'plane', 'katam', 'allen',
        'hex key', 'socket', 'ratchet', 'punch', 'awl', 'staple gun', 'riveter',
        'caulking gun', 'grease gun', 'glass cutter', 'tile cutter',
        // Power tools & accessories
        'drill', 'barena', 'bareno', 'grinder', 'angle grinder', 'sander',
        'polisher', 'jigsaw', 'circular saw', 'miter saw', 'table saw',
        'chainsaw', 'reciprocating', 'rotary hammer', 'impact driver',
        'impact wrench', 'heat gun', 'blower', 'router', 'planer', 'welder',
        'welding', 'soldering', 'compressor', 'generator', 'pressure washer',
        'drill bit', 'cutting disc', 'grinding disc', 'flap disc', 'saw blade',
        'hole saw', 'chuck', 'carbon brush',
        // Electrical & lighting
        'wire', 'kawad', 'alambre', 'cable', 'kable', 'thhn', 'tw wire',
        'flat cord', 'extension cord', 'royal cord', 'pdx', 'romex', 'outlet',
        'saksakan', 'convenience outlet', 'switch', 'suwits', 'breaker',
        'circuit breaker', 'panel board', 'safety switch', 'fuse', 'plug',
        'receptacle', 'socket', 'junction box', 'utility box', 'pull box',
        'conduit', 'flexible hose', 'molding', 'electrical tape', 'tester',
        'multimeter', 'clamp meter', 'bulb', 'bombilya', 'bumbilya', 'led',
        'lamp', 'fluorescent', 'tube light', 'floodlight', 'spotlight',
        'downlight', 'emergency light', 'flashlight', 'panel light', 'ballast',
        'starter', 'insulator', 'terminal', 'contactor', 'relay', 'transformer',
        // Plumbing & sanitary
        'pipe', 'tubo', 'pvc', 'upvc', 'cpvc', 'ppr', 'gi pipe', 'hdpe',
        'pe pipe', 'faucet', 'gripo', 'valve', 'balbula', 'gate valve',
        'ball valve', 'check valve', 'angle valve', 'float valve', 'foot valve',
        'elbow', 'siko', 'tee', 'coupling', 'kabo', 'reducer', 'adapter',
        'union', 'nipple', 'bushing', 'cap', 'plug', 'flange', 'trap', 'p-trap',
        'floor drain', 'strainer', 'hose', 'garden hose', 'bibb', 'shower',
        'bidet', 'lavatory', 'sink', 'toilet', 'water closet', 'cistern',
        'tank fittings', 'teflon', 'thread tape', 'solvent cement', 'neltex',
        'pump', 'water pump', 'submersible', 'pressure tank', 'water meter',
        // Paints, coatings, solvents & painting tools
        'paint', 'pintura', 'latex', 'enamel', 'qde', 'acrylic', 'elastomeric',
        'primer', 'sealer', 'varnish', 'lacquer', 'stain', 'wood stain',
        'polyurethane', 'epoxy', 'thinner', 'reducer', 'turpentine', 'solvent',
        'tinting', 'acricolor', 'oil tinting', 'roof paint', 'roofgard',
        'spray paint', 'bosny', 'boysen', 'davies', 'island', 'rain or shine',
        'sun & rain', 'plexibond', 'permaplast', 'konstrukt', 'aquapoxy',
        'acri-color', 'red oxide', 'metal primer', 'masonry', 'flatwall',
        'semi-gloss', 'gloss', 'matte', 'chalkboard paint', 'traffic paint',
        'automotive', 'topcoat', 'clear coat', 'dead flat', 'sanding sealer',
        'paint brush', 'paintbrush', 'brush', 'brotsa', 'roller', 'baby roller',
        'paint tray', 'roller frame', 'drop cloth', 'tint',
        // Adhesives, tapes, sealants & abrasives
        'tape', 'masking tape', 'duct tape', 'packaging tape', 'double sided',
        'gasa', 'mesh tape', 'sandpaper', 'liha', 'abrasive', 'grit',
        'emery', 'sharpening stone', 'whetsone', 'panghasa', 'glue', 'pandikit',
        'kola', 'rugby', 'contact cement', 'wood glue', 'super glue',
        'cyanoacrylate', 'silicone', 'sealant', 'vulcaseal', 'elastoseal',
        'caulk', 'waterstop', 'pioneer', 'mighty bond', 'stickwell',
        // Building materials, masonry, wood & roofing
        'cement', 'semento', 'portland', 'pozzolan', 'sand', 'buhangin',
        'gravel', 'graba', 'hollow block', 'chb', 'brick', 'concrete',
        'mortar', 'grout', 'tile grout', 'tile adhesive', 'skim coat',
        'skimcoat', 'putty', 'masilya', 'patching', 'gypsum', 'hardiflex',
        'fiber cement', 'ficem', 'plywood', 'marine plywood', 'phenolic',
        'plyboard', 'mdf', 'lawanit', 'hardboard', 'lumber', 'kahoy',
        'coco lumber', 'good lumber', 'stud', 'purlins', 'furring', 'angle bar',
        'flat bar', 'square bar', 'round bar', 'rebar', 'deformed bar', 'bakal',
        'asero', 'steel', 'gi sheet', 'yero', 'corrugated', 'roofing', 'ridge',
        'gutter', 'flashing', 'insulation', 'foam', 'tarpaulin', 'screen',
        'wire mesh', 'chicken wire', 'barbed wire', 'cyclone wire', 'hog wire',
        'tile', 'tiles', 'granite', 'marble', 'glass', 'salamin', 'waterproofing',
        'solignum', 'termite',
        // Measuring & layout
        'measuring tape', 'tape measure', 'metro', 'ruler', 'caliper', 'vernier',
        'micrometer', 'spirit level', 'level bar', 'plumb bob', 'hulog',
        'chalk line', 'try square', 'steel square', 'iskwala', 'protractor',
        'laser level', 'weighing scale', 'gauge',
        // Safety / PPE & workshop maintenance
        'glove', 'gloves', 'safety', 'goggles', 'face shield', 'welding mask',
        'helmet', 'hard hat', 'respirator', 'dust mask', 'safety shoes',
        'safety boots', 'reflective vest', 'safety vest', 'harness', 'earplug',
        'earmuff', 'kneepad', 'fire extinguisher', 'lubricant', 'wd-40', 'wd40',
        'grease', 'grasa', 'machine oil', 'motor oil', 'penetrating oil',
        'rust remover', 'degreaser', 'bucket', 'timba', 'balde', 'pale',
        'wheelbarrow', 'kariton', 'ladder', 'hagdan', 'scaffold', 'scaffolding',
        // Generic hardware indicator used in tests / catalog
        'hardware', 'tool', 'tools', 'equipment', 'supply', 'fitting',
    ];

    /**
     * Load bundled store dataset products once per worker process.
     *
     * @return list<array<string,mixed>>
     */
    public static function datasetProducts(): array
    {
        if (static::$datasetProducts !== null) {
            return static::$datasetProducts;
        }

        $path = database_path('data/store_dataset.json');
        if (! is_file($path)) {
            return static::$datasetProducts = [];
        }

        $decoded = json_decode((string) file_get_contents($path), true);
        $rows = is_array($decoded['products'] ?? null) ? $decoded['products'] : [];

        return static::$datasetProducts = $rows;
    }

    /**
     * Analyze a product name and optional spec against hardware rules, existing
     * products, and the store dataset.
     *
     * @param  list<string>  $availableCategories
     * @return array{
     *   is_hardware: bool,
     *   explicit_non_hardware: bool,
     *   confident_hardware: bool,
     *   rejection_reason: ?string,
     *   category: string,
     *   receiving_unit: string,
     *   spec_value: string,
     *   reorder_threshold: int
     * }
     */
    public static function analyze(string $name, ?string $spec = null, array $availableCategories = []): array
    {
        $trimmed = trim($name);
        $normalized = HardwareTerms::normalize($trimmed);

        // Must contain at least 2 letters and not look like pure keyboard mash.
        $lettersOnly = preg_replace('/[^a-z]/i', '', $normalized) ?? '';
        if (strlen($lettersOnly) < 2 || self::looksLikeGibberish($lettersOnly)) {
            return [
                'is_hardware' => false,
                'explicit_non_hardware' => true,
                'confident_hardware' => false,
                'rejection_reason' => "\"{$trimmed}\" is not recognized as hardware equipment. Please choose a valid hardware item.",
                'category' => '',
                'receiving_unit' => 'piece',
                'spec_value' => '',
                'reorder_threshold' => 5,
            ];
        }

        // 1) Check existing non-defect products in database first.
        $existingMatch = self::matchExistingOrDataset($normalized);
        if ($existingMatch !== null) {
            $unit = self::normalizeUnit((string) ($existingMatch['receiving_unit'] ?? 'piece'));
            $extractedSpec = self::extractSpecValue($trimmed, $spec);
            $matchedSpec = $extractedSpec !== '' ? $extractedSpec : (string) ($existingMatch['spec_value'] ?? '');
            $cat = self::matchStoreCategory(
                (string) ($existingMatch['category'] ?? ''),
                $trimmed,
                $availableCategories
            );

            return [
                'is_hardware' => true,
                'explicit_non_hardware' => false,
                'confident_hardware' => true,
                'rejection_reason' => null,
                'category' => $cat,
                'receiving_unit' => $unit,
                'spec_value' => $matchedSpec,
                'reorder_threshold' => max(1, (int) ($existingMatch['reorder_threshold'] ?? 10)),
            ];
        }

        // 2) Check explicit non-hardware terms BEFORE hardware patterns unless a hardware term also appears.
        $hasHardwareKeyword = self::matchesHardwareVocabulary($normalized);
        $nonHardwareHit = self::matchesNonHardware($normalized);

        if ($nonHardwareHit !== null && ! $hasHardwareKeyword) {
            return [
                'is_hardware' => false,
                'explicit_non_hardware' => true,
                'confident_hardware' => false,
                'rejection_reason' => 'Invalid product name.',
                'category' => '',
                'receiving_unit' => 'piece',
                'spec_value' => '',
                'reorder_threshold' => 5,
            ];
        }

        // 3) Derive unit, size, reorder threshold, and category from hardware rules.
        $unitAndSize = self::inferUnitAndSize($trimmed, $spec);
        $rawCategory = self::inferCanonicalCategory($trimmed);
        $matchedCategory = self::matchStoreCategory($rawCategory, $trimmed, $availableCategories);

        return [
            'is_hardware' => $hasHardwareKeyword,
            'explicit_non_hardware' => false,
            'confident_hardware' => $hasHardwareKeyword,
            'rejection_reason' => $hasHardwareKeyword
                ? null
                : "\"{$trimmed}\" is not recognized as hardware equipment or construction supply.",
            'category' => $matchedCategory,
            'receiving_unit' => $unitAndSize['unit'],
            'spec_value' => $unitAndSize['spec_value'],
            'reorder_threshold' => $unitAndSize['reorder_threshold'],
        ];
    }

    /**
     * Map any canonical/AI category name + product keywords onto one of the
     * store's actual categories (case-insensitive, with semantic fallbacks for
     * both standard 7-category and 13-category SPRJ datasets).
     *
     * @param  list<string>  $availableCategories
     */
    public static function matchStoreCategory(string $candidateCategory, string $productName, array $availableCategories): string
    {
        $cleanCats = array_values(array_filter(
            array_map(static fn ($c) => trim((string) $c), $availableCategories),
            static fn ($c) => $c !== '' && strcasecmp($c, 'Uncategorized') !== 0
        ));

        if ($cleanCats === []) {
            return $candidateCategory !== '' && strcasecmp($candidateCategory, 'Uncategorized') !== 0
                ? $candidateCategory
                : 'Hand Tools';
        }

        // 1) Exact case-insensitive match.
        foreach ($cleanCats as $cat) {
            if (strcasecmp($cat, trim($candidateCategory)) === 0) {
                return $cat;
            }
        }

        $haystack = strtolower($productName . ' ' . HardwareTerms::translate($productName) . ' ' . $candidateCategory);

        // 2) Semantic rules supporting both classic categories and the 13-category store dataset.
        $semanticPreferences = [
            [
                'pattern' => '/\b(spray\s*paint|bosny|aerosol)\b/i',
                'targets' => ['Spray Paints', 'Paints & Coatings', 'Painting'],
            ],
            [
                'pattern' => '/\b(roof|roofgard|rain\s*or\s*shine|sun\s*&\s*rain)\b/i',
                'targets' => ['Roofing Paints', 'Paints & Coatings', 'Building Materials'],
            ],
            [
                'pattern' => '/\b(thinner|reducer|solvent|turpentine)\b/i',
                'targets' => ['Thinners & Reducers', 'Paints & Coatings', 'Painting'],
            ],
            [
                'pattern' => '/\b(tinting|acricolor|acri-color|tint)\b/i',
                'targets' => ['Tinting Colors', 'Paints & Coatings', 'Painting'],
            ],
            [
                'pattern' => '/\b(primer|sealer|red\s*oxide|flatwall)\b/i',
                'targets' => ['Primers & Sealers', 'Paints & Coatings', 'Painting'],
            ],
            [
                'pattern' => '/\b(enamel|qde)\b/i',
                'targets' => ['Enamel Paints', 'Paints & Coatings', 'Painting'],
            ],
            [
                'pattern' => '/\b(varnish|lacquer|wood\s*stain|automotive|polyurethane|topcoat|clear\s*coat)\b/i',
                'targets' => ['Automotive & Wood Finishes', 'Paints & Coatings', 'Painting'],
            ],
            [
                'pattern' => '/\b(putty|masilya|skim\s*coat|skimcoat|waterproof|plexibond|permaplast|vulcaseal|elastoseal|sealant|epoxy|caulk)\b/i',
                'targets' => ['Putty, Skim Coat & Waterproofing', 'Adhesives', 'Building Materials', 'Paints & Coatings'],
            ],
            [
                'pattern' => '/\b(brush|brotsa|roller|tray|scraper|drop\s*cloth|painting\s*tool)\b/i',
                'targets' => ['Painting Tools & Accessories', 'Paints & Coatings', 'Painting', 'Hand Tools'],
            ],
            [
                'pattern' => '/\b(latex|masonry\s*paint|paint|pintura|elastomeric)\b/i',
                'targets' => ['Latex & Masonry Paints', 'Paints & Coatings', 'Painting', 'Enamel Paints'],
            ],
            [
                'pattern' => '/\b(tape|sandpaper|liha|abrasive|disc|grit|mesh\s*tape|gasa|teflon)\b/i',
                'targets' => ['Abrasives & Tapes', 'Hand Tools', 'Plumbing', 'Painting Tools & Accessories'],
            ],
            [
                'pattern' => '/\b(wire|kawad|cable|thhn|cord|outlet|saksakan|switch|suwits|breaker|bulb|bombilya|led|lamp|ilaw|plug|socket|receptacle|conduit|junction|electrical|lighting|volt|watt|awg|battery|tester)\b/i',
                'targets' => ['Electrical', 'Electrical Supplies', 'Lighting', 'Electronics'],
            ],
            [
                'pattern' => '/\b(drill|barena|grinder|sander|jigsaw|circular\s*saw|miter|welder|welding|soldering|compressor|blower|router|planer|impact|rotary|power\s*tool)\b/i',
                'targets' => ['Power Tools', 'Tile & Construction Hardware', 'Hand Tools'],
            ],
            [
                'pattern' => '/\b(nail|pako|screw|turnilyo|tornilyo|bolt|perno|nut|washer|rivet|staple|anchor|tox|fastener)\b/i',
                'targets' => ['Fasteners', 'Tile & Construction Hardware', 'Building Materials'],
            ],
            [
                'pattern' => '/\b(pipe|tubo|pvc|faucet|gripo|valve|balbula|elbow|siko|coupling|tee|hose|drain|shower|bidet|sink|toilet|plumbing|pump)\b/i',
                'targets' => ['Plumbing', 'Tile & Construction Hardware', 'Building Materials'],
            ],
            [
                'pattern' => '/\b(cement|semento|sand|buhangin|gravel|graba|lumber|kahoy|plywood|rebar|bakal|steel|yero|roofing|hollow|block|tile|tiles|grout|gypsum|hardiflex|building)\b/i',
                'targets' => ['Building Materials', 'Tile & Construction Hardware', 'Lumber', 'Putty, Skim Coat & Waterproofing'],
            ],
            [
                'pattern' => '/\b(hammer|martilyo|mallet|wrench|liyabe|pliers|plais|screwdriver|destornilyador|distornilyador|chisel|saw|lagari|shovel|pala|crowbar|trowel|clamp|cutter|knife|padlock|kandado|hinge|bisagra|lock|measure|measuring|level|caliper|glove|helmet|goggles|safety|hand\s*tool)\b/i',
                'targets' => ['Hand Tools', 'Measuring', 'Safety', 'Tile & Construction Hardware'],
            ],
        ];

        foreach ($semanticPreferences as $rule) {
            if (preg_match($rule['pattern'], $haystack)) {
                foreach ($rule['targets'] as $target) {
                    foreach ($cleanCats as $cat) {
                        if (strcasecmp($cat, $target) === 0) {
                            return $cat;
                        }
                    }
                }
            }
        }

        // 3) Substring / word-overlap match against available categories.
        $candWords = array_filter(
            preg_split('/[^a-z0-9]+/i', strtolower($candidateCategory)) ?: [],
            static fn ($w) => strlen($w) >= 4
        );
        foreach ($cleanCats as $cat) {
            $lowerCat = strtolower($cat);
            foreach ($candWords as $word) {
                if (str_contains($lowerCat, $word)) {
                    return $cat;
                }
            }
        }

        // 4) Final fallback to a general hardware category present in the store.
        foreach (['Tile & Construction Hardware', 'Hand Tools', 'Building Materials'] as $general) {
            foreach ($cleanCats as $cat) {
                if (strcasecmp($cat, $general) === 0) {
                    return $cat;
                }
            }
        }

        return $cleanCats[0];
    }

    public static function normalizeUnit(string $unit): string
    {
        $u = strtolower(trim($unit));
        $aliases = [
            'pc' => 'piece',
            'pcs' => 'piece',
            'pieces' => 'piece',
            'in' => 'inch',
            'inches' => 'inch',
            'mm' => 'millimeter',
            'cm' => 'centimeter',
            'm' => 'meter',
            'meters' => 'meter',
            'ft' => 'foot',
            'feet' => 'foot',
            'kg' => 'kilogram',
            'kilo' => 'kilogram',
            'g' => 'gram',
            'grams' => 'gram',
            'oz' => 'ounce',
            'l' => 'liter',
            'liters' => 'liter',
            'litre' => 'liter',
            'ml' => 'milliliter',
            'gal' => 'gallon',
            'v' => 'volt',
            'volts' => 'volt',
            'w' => 'watt',
            'watts' => 'watt',
            'awg' => 'gauge',
            'bx' => 'box',
            'sck' => 'sack',
            'pk' => 'pack',
            'rl' => 'roll',
            'bdl' => 'bundle',
            'btl' => 'bottle',
            'tb' => 'tube',
            'sht' => 'sheet',
        ];

        $mapped = $aliases[$u] ?? $u;

        return in_array($mapped, self::ALLOWED_UNITS, true) ? $mapped : 'piece';
    }

    /**
     * Format a size + unit into the spec string consumed by SkuGenerator::next.
     */
    public static function formatSpecWithUnit(?string $specValue, string $unit): string
    {
        $cleanSpec = trim((string) preg_replace('/[^0-9\/ ]/', '', (string) $specValue));
        $cleanSpec = trim((string) preg_replace('/\s+/', ' ', $cleanSpec));
        if ($cleanSpec === '') {
            return '';
        }

        $suffix = self::UNIT_SUFFIXES[$unit] ?? $unit;

        return $cleanSpec . $suffix;
    }

    private static function looksLikeGibberish(string $letters): bool
    {
        if (strlen($letters) >= 5 && ! preg_match('/[aeiouy]/i', $letters)) {
            return true;
        }
        if (preg_match('/^(asdf|qwer|zxcv|hjkl|aaaa|bbbb|xxxx|zzzz)/i', $letters)) {
            return true;
        }

        return false;
    }

    /**
     * @return array<string,mixed>|null
     */
    private static function matchExistingOrDataset(string $normalized): ?array
    {
        if ($normalized === '') {
            return null;
        }

        // Check DB products first (ignoring trailing size tokens when comparing base names).
        try {
            $dbProducts = Product::query()
                ->where('is_defect', false)
                ->get(['name', 'category', 'receiving_unit', 'reorder_threshold']);

            foreach ($dbProducts as $p) {
                $pNorm = HardwareTerms::normalize((string) $p->name);
                $pBase = self::stripTrailingSize($pNorm);
                if ($pNorm === $normalized || ($pBase !== '' && strlen($pBase) >= 4 && ($pBase === $normalized || str_starts_with($normalized, $pBase . ' ')))) {
                    return [
                        'category' => $p->category,
                        'receiving_unit' => $p->receiving_unit ?: 'piece',
                        'spec_value' => self::extractSpecValue((string) $p->name, null),
                        'reorder_threshold' => $p->reorder_threshold ?: 10,
                    ];
                }
            }
        } catch (\Throwable) {
            // DB may not be migrated in isolated unit contexts; fall through safely.
        }

        foreach (self::datasetProducts() as $item) {
            $itemName = (string) ($item['name'] ?? '');
            $iNorm = HardwareTerms::normalize($itemName);
            $iBase = self::stripTrailingSize($iNorm);

            if ($iNorm === $normalized || ($iBase !== '' && strlen($iBase) >= 4 && ($iBase === $normalized || str_starts_with($normalized, $iBase . ' ')))) {
                return [
                    'category' => (string) ($item['category'] ?? ''),
                    'receiving_unit' => (string) ($item['receiving_unit'] ?? 'piece'),
                    'spec_value' => self::extractSpecValue($itemName, null),
                    'reorder_threshold' => (int) ($item['reorder_threshold'] ?? 10),
                ];
            }
        }

        return null;
    }

    private static function stripTrailingSize(string $normalized): string
    {
        return trim((string) preg_replace(
            '/\s+\d+(?:\s+\d+\s+\d+|\s+\d+)?\s*(?:oz|in|inch|mm|cm|m|ft|kg|g|l|ml|gal|v|w|awg|pc|pcs|rl|sht|bx|sck|set)?$/i',
            '',
            $normalized
        ));
    }

    private static function matchesNonHardware(string $normalized): ?string
    {
        foreach (self::NON_HARDWARE_TERMS as $term) {
            $normTerm = HardwareTerms::normalize($term);
            if ($normTerm !== '' && preg_match('/(^|\s)' . preg_quote($normTerm, '/') . '(\s|$)/i', $normalized)) {
                return $term;
            }
        }

        return null;
    }

    private static function matchesHardwareVocabulary(string $normalized): bool
    {
        $translated = HardwareTerms::translate($normalized);
        $combined = trim($normalized . ' ' . $translated);

        foreach (self::HARDWARE_PATTERNS as $term) {
            $normTerm = HardwareTerms::normalize($term);
            if ($normTerm !== '' && preg_match('/(^|\s)' . preg_quote($normTerm, '/') . 's?(\s|$)/i', $combined)) {
                return true;
            }
        }

        foreach (array_keys(HardwareTerms::keywords()) as $kw) {
            $normKw = HardwareTerms::normalize((string) $kw);
            if ($normKw !== '' && preg_match('/(^|\s)' . preg_quote($normKw, '/') . 's?(\s|$)/i', $combined)) {
                return true;
            }
        }

        return false;
    }

    private static function extractSpecValue(string $name, ?string $explicitSpec): string
    {
        $rawSpec = trim((string) $explicitSpec);
        if ($rawSpec !== '' && preg_match('/^(\d+(?:[\s\-]+\d+\/\d+|\/\d+)?)/', $rawSpec, $m)) {
            return str_replace('-', ' ', trim($m[1]));
        }

        if (preg_match('/\b(\d+(?:\s+\d+\/\d+|\/\d+)?)\s*(oz|in|inch|mm|cm|m|ft|kg|g|L|mL|gal|V|W|AWG|pc|rl|sht)\b/i', $name, $m)) {
            return trim((string) preg_replace('/\s+/', ' ', $m[1]));
        }

        return '';
    }

    /**
     * @return array{unit:string,spec_value:string,reorder_threshold:int}
     */
    private static function inferUnitAndSize(string $name, ?string $explicitSpec): array
    {
        $extracted = self::extractSpecValue($name, $explicitSpec);
        $text = $name . ' ' . HardwareTerms::translate($name);

        // If the name explicitly mentions a unit suffix right after a number, honor it.
        if (preg_match('/\b(\d+(?:\s+\d+\/\d+|\/\d+)?)\s*(oz|in|mm|cm|m|ft|kg|g|L|mL|gal|V|W|AWG|pc|rl|sht)\b/i', $name, $um)) {
            $unit = self::normalizeUnit($um[2]);
            return [
                'unit' => $unit,
                'spec_value' => $extracted,
                'reorder_threshold' => 10,
            ];
        }

        $rules = [
            ['pattern' => '/\b(pako|nail|nails|turnilyo|tornilyo|screw|screws|bolt|bolts)\b/i', 'unit' => 'inch', 'size' => '2', 'reorder' => 20],
            ['pattern' => '/\b(pipe|tubo|pvc|conduit|hose|brush|brotsa|roller|masking\s*tape|teflon)\b/i', 'unit' => 'inch', 'size' => '1', 'reorder' => 12],
            ['pattern' => '/\b(wire|kawad|cable|thhn)\b/i', 'unit' => 'gauge', 'size' => '12', 'reorder' => 20],
            ['pattern' => '/\b(spray\s*paint|bosny|solvent\s*cement|qde\s*.*500)\b/i', 'unit' => 'milliliter', 'size' => '400', 'reorder' => 10],
            ['pattern' => '/\b(paint|pintura|latex|enamel|qde|primer|sealer|varnish|lacquer|thinner|reducer|plexibond|roofgard|rain\s*or\s*shine)\b/i', 'unit' => 'liter', 'size' => '4', 'reorder' => 8],
            ['pattern' => '/\b(cement|semento|skim\s*coat|skimcoat)\b/i', 'unit' => 'kilogram', 'size' => '40', 'reorder' => 15],
            ['pattern' => '/\b(putty|masilya|grout|tile\s*adhesive)\b/i', 'unit' => 'kilogram', 'size' => '1', 'reorder' => 10],
            ['pattern' => '/\b(hammer|martilyo|mallet)\b/i', 'unit' => 'ounce', 'size' => '16', 'reorder' => 8],
            ['pattern' => '/\b(bulb|bombilya|led|lamp|floodlight|spotlight|tube\s*light|soldering)\b/i', 'unit' => 'watt', 'size' => '12', 'reorder' => 12],
            ['pattern' => '/\b(cordless\s*drill|impact\s*driver|impact\s*wrench|battery)\b/i', 'unit' => 'volt', 'size' => '18', 'reorder' => 4],
            ['pattern' => '/\b(drill|barena|grinder|sander|jigsaw|circular\s*saw|welder|blower)\b/i', 'unit' => 'watt', 'size' => '650', 'reorder' => 4],
            ['pattern' => '/\b(padlock|kandado|hinge|bisagra)\b/i', 'unit' => 'millimeter', 'size' => '50', 'reorder' => 10],
            ['pattern' => '/\b(measuring\s*tape|tape\s*measure|extension\s*cord|rope|lubid)\b/i', 'unit' => 'meter', 'size' => '5', 'reorder' => 10],
            ['pattern' => '/\b(sandpaper|liha|plywood|hardiflex|gi\s*sheet|yero)\b/i', 'unit' => 'sheet', 'size' => '1', 'reorder' => 15],
        ];

        foreach ($rules as $rule) {
            if (preg_match($rule['pattern'], $text)) {
                return [
                    'unit' => $rule['unit'],
                    'spec_value' => $extracted !== '' ? $extracted : $rule['size'],
                    'reorder_threshold' => $rule['reorder'],
                ];
            }
        }

        return [
            'unit' => 'piece',
            'spec_value' => $extracted !== '' ? $extracted : '1',
            'reorder_threshold' => 10,
        ];
    }

    private static function inferCanonicalCategory(string $name): string
    {
        $cat = HardwareTerms::categoryFor($name);
        if ($cat !== '' && strcasecmp($cat, 'Uncategorized') !== 0) {
            return $cat;
        }

        $text = $name . ' ' . HardwareTerms::translate($name);
        if (preg_match('/\b(paint|pintura|latex|enamel|qde|primer|sealer|varnish|lacquer|thinner|tint|bosny|boysen|davies)\b/i', $text)) {
            return 'Paints & Coatings';
        }
        if (preg_match('/\b(tape|sandpaper|liha|abrasive|disc)\b/i', $text)) {
            return 'Abrasives & Tapes';
        }
        if (preg_match('/\b(cement|semento|putty|masilya|skim|waterproof|plexibond|plywood|lumber|rebar|tile|grout)\b/i', $text)) {
            return 'Building Materials';
        }

        return 'Hand Tools';
    }
}
