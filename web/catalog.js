// Item catalogue: picks an icon and an aisle for each item name.
// Format: [category, emoji or 'img:<path>' for a custom picture, 'keyword|keyword|...']. The longest matching keyword wins,
// so "ice cream" beats "cream" and "sweet potato" beats "potato".
window.CATALOG = [
  // Fruits & Vegetables
  ['Fruits & Vegetables', '🍎', 'apple|apples'],
  ['Fruits & Vegetables', '🍌', 'banana'],
  ['Fruits & Vegetables', '🍊', 'orange|satsuma|clementine|mandarin|easy peeler'],
  ['Fruits & Vegetables', '🍋', 'lemon'],
  ['Fruits & Vegetables', 'img:icons/lime.svg', 'lime|limes'],
  ['Fruits & Vegetables', '🍇', 'grape'],
  ['Fruits & Vegetables', '🍓', 'strawberr'],
  ['Fruits & Vegetables', '🫐', 'blueberr|blackberr|berries'],
  ['Fruits & Vegetables', '🍓', 'raspberr'],
  ['Fruits & Vegetables', '🍐', 'pear'],
  ['Fruits & Vegetables', '🍑', 'peach|nectarine|apricot'],
  ['Fruits & Vegetables', '🍒', 'cherr'],
  ['Fruits & Vegetables', '🍍', 'pineapple'],
  ['Fruits & Vegetables', '🥭', 'mango'],
  ['Fruits & Vegetables', '🍈', 'melon|cantaloupe|honeydew'],
  ['Fruits & Vegetables', '🍉', 'watermelon'],
  ['Fruits & Vegetables', '🥝', 'kiwi'],
  ['Fruits & Vegetables', '🥑', 'avocado'],
  ['Fruits & Vegetables', '🍅', 'tomato|tomatoes|cherry tomato'],
  ['Fruits & Vegetables', '🥔', 'potato|potatoes|new potatoes|baby potatoes'],
  ['Fruits & Vegetables', '🍠', 'sweet potato'],
  ['Fruits & Vegetables', '🧅', 'onion|shallot|red onion|spring onion'],
  ['Fruits & Vegetables', '🧄', 'garlic'],
  ['Fruits & Vegetables', '🥕', 'carrot|parsnip|swede|turnip'],
  ['Fruits & Vegetables', '🥦', 'broccoli|tenderstem|cauliflower|brussels sprout|sprouts'],
  ['Fruits & Vegetables', '🥬', 'lettuce|spinach|kale|cabbage|pak choi|chard|salad leaves|rocket|bag of salad|salad'],
  ['Fruits & Vegetables', '🥒', 'cucumber|courgette'],
  ['Fruits & Vegetables', '🫑', 'pepper|peppers|bell pepper'],
  ['Fruits & Vegetables', '🌶️', 'chilli|chillies|jalapeno'],
  ['Fruits & Vegetables', '🍆', 'aubergine'],
  ['Fruits & Vegetables', '🍄‍🟫', 'mushroom'],
  ['Fruits & Vegetables', '🌽', 'sweetcorn|corn on the cob'],
  ['Fruits & Vegetables', '🫛', 'green beans|mangetout|sugar snap|edamame'],
  ['Fruits & Vegetables', '🥬', 'leek|celery|asparagus|fennel|beetroot|radish|butternut|squash'],
  ['Fruits & Vegetables', '🌿', 'basil|coriander|parsley|mint|thyme|rosemary|dill|fresh herbs'],
  ['Fruits & Vegetables', '🫚', 'ginger'],
  ['Fruits & Vegetables', '🥥', 'coconut'],
  ['Fruits & Vegetables', '🍎', 'fruit|veg|vegetables'],

  // Bread & Pastries
  ['Bread & Pastries', '🍞', 'bread|loaf|sourdough|wholemeal|sliced white|seeded'],
  ['Bread & Pastries', '🥖', 'baguette|ciabatta|french stick'],
  ['Bread & Pastries', '🥐', 'croissant|pain au chocolat|pastry|pastries|danish'],
  ['Bread & Pastries', '🥯', 'bagel'],
  ['Bread & Pastries', '🫓', 'wrap|wraps|tortilla|pitta|naan|flatbread'],
  ['Bread & Pastries', '🍞', 'roll|rolls|bap|baps|brioche|crumpet|muffin|english muffin|hot cross bun|buns|teacake'],
  ['Bread & Pastries', '🍰', 'cake|doughnut|donut|cookies'],

  // Meat & Fish
  ['Meat & Fish', '🍗', 'chicken|chicken breast|chicken thigh|drumstick|turkey'],
  ['Meat & Fish', '🥩', 'beef|steak|mince|lamb|pork|pork chop|gammon|joint'],
  ['Meat & Fish', '🥓', 'bacon|pancetta|lardons'],
  ['Meat & Fish', '🌭', 'sausage|sausages|chipolata|hot dog'],
  ['Meat & Fish', '🍔', 'burger|burgers'],
  ['Meat & Fish', '🍖', 'ham|salami|chorizo|prosciutto|pastrami|cooked meat'],
  ['Meat & Fish', '🐟', 'fish|salmon|cod|haddock|tuna steak|mackerel|sea bass|trout|smoked salmon|fish fingers'],
  ['Meat & Fish', '🦐', 'prawn|prawns|shrimp|mussels|scampi'],

  // Milk & Cheese
  ['Milk & Cheese', '🥛', 'milk|semi skimmed|skimmed|whole milk|oat milk|almond milk|soya milk'],
  ['Milk & Cheese', '🧀', 'cheese|cheddar|mozzarella|parmesan|feta|halloumi|brie|camembert|stilton|cream cheese|grated cheese|cheese slices'],
  ['Milk & Cheese', '🧈', 'butter|spread|margarine|lurpak'],
  ['Milk & Cheese', '🥚', 'egg|eggs|free range eggs'],
  ['Milk & Cheese', '🥣', 'yoghurt|yogurt|greek yoghurt|skyr|fromage frais'],
  ['Milk & Cheese', '🥛', 'cream|double cream|single cream|sour cream|creme fraiche|custard'],

  // Chilled & Convenience
  ['Chilled & Convenience', '🥗', 'hummus|houmous|dip|dips|guacamole|salsa|coleslaw|potato salad'],
  ['Chilled & Convenience', '🍕', 'pizza|fresh pizza'],
  ['Chilled & Convenience', '🍱', 'ready meal|lasagne|curry|soup|fresh soup|sandwich|sushi|quiche|pie|pies|sausage roll'],
  ['Chilled & Convenience', '🧆', 'tofu|falafel|quorn|tempeh|vegan'],
  ['Chilled & Convenience', '🍝', 'fresh pasta|gnocchi|tortellini|ravioli|pesto'],

  // Grain Products
  ['Grain Products', '🍝', 'pasta|spaghetti|penne|fusilli|linguine|lasagne sheets|macaroni|tagliatelle'],
  ['Grain Products', '🍚', 'rice|basmati|risotto|microwave rice|couscous|quinoa|bulgur'],
  ['Grain Products', '🍜', 'noodles|ramen|egg noodles'],
  ['Grain Products', '🥣', 'cereal|cornflakes|granola|muesli|weetabix|porridge|oats|rice krispies'],
  ['Grain Products', '🌾', 'flour|plain flour|self raising|bread flour|crackers|crispbread|rice cakes|oatcakes'],

  // Ingredients & Spices
  ['Ingredients & Spices', '🥫', 'tin|tins|tinned|baked beans|beans|chopped tomatoes|passata|tomato puree|chickpeas|lentils|kidney beans|tuna|sweetcorn tin|coconut milk'],
  ['Ingredients & Spices', '🫙', 'sauce|pasta sauce|curry paste|ketchup|mayo|mayonnaise|mustard|brown sauce|soy sauce|sriracha|chutney|pickle|gravy|stock|stock cube|oxo'],
  ['Ingredients & Spices', '🫒', 'oil|olive oil|vegetable oil|sunflower oil|vinegar|olives'],
  ['Ingredients & Spices', '🧂', 'salt|black pepper|sea salt|pepper grinder'],
  ['Ingredients & Spices', 'img:icons/jar-spice.svg', 'spice|spices|paprika|smoked paprika|cumin|cinnamon|chilli flakes|chilli powder|cayenne|curry powder|turmeric|nutmeg|garam masala|ground coriander|ground ginger|five spice|cloves|allspice'],
  ['Ingredients & Spices', 'img:icons/jar-herb.svg', 'oregano|herbs|dried herbs|mixed herbs|herbes de provence|italian herbs|bay leaves|dried thyme|dried oregano|dried basil|dried parsley|dried rosemary|dried dill|dried mint|dried sage|sage|tarragon'],
  ['Ingredients & Spices', '🍯', 'honey|jam|marmalade|peanut butter|nutella|syrup|maple syrup'],
  ['Ingredients & Spices', '🧁', 'sugar|icing sugar|baking powder|bicarbonate|yeast|vanilla|cocoa|chocolate chips'],
  ['Ingredients & Spices', '🥜', 'nuts|almonds|cashews|walnuts|peanuts|seeds|raisins|dried fruit'],

  // Snacks & Sweets
  ['Snacks & Sweets', '🍫', 'chocolate|chocolate bar|dairy milk'],
  ['Snacks & Sweets', '🍪', 'biscuit|biscuits|digestives|hobnobs|cookie'],
  ['Snacks & Sweets', '🥨', 'crisps|pretzels|popcorn|tortilla chips|nachos|snack|snacks'],
  ['Snacks & Sweets', '🍬', 'sweets|haribo|mints|chewing gum|gum'],
  ['Snacks & Sweets', '🍿', 'cereal bars|flapjack'],

  // Beverages
  ['Beverages', '☕', 'coffee|instant coffee|coffee beans|coffee pods'],
  ['Beverages', '🫖', 'tea|tea bags|green tea|herbal tea'],
  ['Beverages', '🧃', 'juice|orange juice|apple juice|squash|cordial'],
  ['Beverages', '💧', 'water|sparkling water|still water'],
  ['Beverages', '🥤', 'cola|coke|lemonade|fizzy|soft drink|energy drink|tonic|soda'],
  ['Beverages', '🍺', 'beer|lager|cider|ale|ipa'],
  ['Beverages', '🍷', 'wine|red wine|white wine|rose|prosecco|champagne'],
  ['Beverages', '🥃', 'gin|vodka|whisky|rum|spirits'],

  // Household
  ['Household', '🧻', 'toilet roll|toilet paper|loo roll|kitchen roll|tissues'],
  ['Household', '🧽', 'washing up liquid|sponge|sponges|scourer|cleaner|bleach|anti bac|antibacterial|cleaning|surface spray|cloths'],
  ['Household', '🧺', 'washing powder|laundry|detergent|fabric conditioner|softener|washing capsules'],
  ['Household', '🍽️', 'dishwasher tablets|dishwasher salt|rinse aid'],
  ['Household', '🗑️', 'bin bags|bin liners|food bags|freezer bags'],
  ['Household', '🧻', 'foil|cling film|baking paper|sandwich bags'],
  ['Household', '🔋', 'batteries|battery|light bulb|bulbs'],

  // Personal Care
  ['Personal Care', '🧴', 'shampoo|conditioner|shower gel|body wash|soap|hand soap|moisturiser|lotion|sun cream|suncream'],
  ['Personal Care', '🪥', 'toothpaste|toothbrush|mouthwash|floss'],
  ['Personal Care', '🧼', 'deodorant|razor|razors|shaving|cotton pads|cotton buds|plasters|paracetamol|ibuprofen|medicine'],
  ['Personal Care', '🍼', 'nappies|wipes|baby wipes|baby food'],

  // Pet Supplies
  ['Pet Supplies', '🐾', 'cat food|dog food|cat litter|pet food|dog treats|cat treats'],

  // Home & Garden
  ['Home & Garden', '🪴', 'flowers|plant|plants|compost|candles|specialbuy'],

  // Frozen
  ['Frozen', '🍦', 'ice cream|ice lolly|lollies|sorbet'],
  ['Frozen', '🧊', 'frozen|ice|frozen veg|frozen berries|frozen pizza|potato waffles|hash browns'],
  ['Frozen', '🫛', 'peas|frozen peas'],
  ['Frozen', '🍟', 'chips|oven chips'],
];
