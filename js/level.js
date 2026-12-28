// GARGENTIC - 30x30 suburban horror house level data (Jon's house, 3:14 AM).
// Right-handed Y-up: floor y=0, ceiling WALL_H=3.2, 1 cell = 1.0m x 1.0m.
// grid[z][x]: z=0 North, z=29 South, x=0 West, x=29 East.
// Wall types: 0=floor 1=wallpaper 2=wood_wall 3=tile_wall 4=hall_wall
//             5=concrete_wall 6=exit_door 7=window_night
window.GARG = window.GARG || {};
GARG.Level = (function () {
  'use strict';

  var W = 30;
  var H = 30;
  var WALL_H = 3.2;

  var grid = [];
  for (var z = 0; z < H; z++) {
    var row = [];
    for (var x = 0; x < W; x++) row.push(4);
    grid.push(row);
  }

  function carve(x0, z0, x1, z1) {
    for (var zz = z0; zz <= z1; zz++) {
      for (var xx = x0; xx <= x1; xx++) {
        grid[zz][xx] = 0;
      }
    }
  }

  // --- Room definitions ---
  // West Wing: x=2..11 | Wall: x=12 | Central Spine: x=13..15 | Wall: x=16 | East Wing: x=17..27
  var rooms = [
    {
      id: 'exit_vestibule', name: 'FRONT VESTIBULE',
      x0: 13, z0: 2, x1: 15, z1: 5,
      floorMat: 'wood', wallType: 2,
      ceilingLight: { x: 14.5, z: 3.5, baseIntensity: 1.05, color: [0.85, 0.88, 1.0], flickerSeed: 1.1 }
    },
    {
      id: 'hall_north', name: 'NORTH HALLWAY',
      x0: 13, z0: 6, x1: 15, z1: 13,
      floorMat: 'wood', wallType: 4,
      ceilingLight: { x: 14.5, z: 9.5, baseIntensity: 0.92, color: [1.0, 0.82, 0.56], flickerSeed: 2.7 }
    },
    {
      id: 'hall_south', name: 'SOUTH HALLWAY',
      x0: 13, z0: 14, x1: 15, z1: 22,
      floorMat: 'wood', wallType: 4,
      ceilingLight: { x: 14.5, z: 18.0, baseIntensity: 0.85, color: [1.0, 0.78, 0.5], flickerSeed: 4.3 }
    },
    {
      id: 'foyer', name: 'FOYER',
      x0: 13, z0: 23, x1: 15, z1: 27,
      floorMat: 'wood', wallType: 2,
      ceilingLight: { x: 14.5, z: 25.0, baseIntensity: 1.1, color: [1.0, 0.84, 0.62], flickerSeed: 5.9 }
    },
    {
      id: 'kitchen', name: 'KITCHEN',
      x0: 2, z0: 2, x1: 11, z1: 9,
      floorMat: 'tile', wallType: 3,
      ceilingLight: { x: 6.5, z: 5.5, baseIntensity: 1.2, color: [0.86, 0.96, 0.9], flickerSeed: 7.2 }
    },
    {
      id: 'dining', name: 'DINING ROOM',
      x0: 2, z0: 11, x1: 11, z1: 18,
      floorMat: 'wood', wallType: 2,
      ceilingLight: { x: 6.5, z: 14.5, baseIntensity: 1.0, color: [1.0, 0.78, 0.5], flickerSeed: 8.8 }
    },
    {
      id: 'laundry', name: 'LAUNDRY CELLAR',
      x0: 2, z0: 20, x1: 11, z1: 27,
      floorMat: 'concrete', wallType: 5,
      ceilingLight: { x: 6.5, z: 23.5, baseIntensity: 0.95, color: [0.8, 0.92, 1.0], flickerSeed: 10.4 }
    },
    {
      id: 'living', name: 'LIVING ROOM',
      x0: 17, z0: 2, x1: 27, z1: 9,
      floorMat: 'carpet', wallType: 1,
      ceilingLight: { x: 22.0, z: 5.5, baseIntensity: 0.82, color: [1.0, 0.8, 0.55], flickerSeed: 12.1 }
    },
    {
      id: 'bathroom', name: 'BATHROOM',
      x0: 17, z0: 11, x1: 27, z1: 18,
      floorMat: 'tile', wallType: 3,
      ceilingLight: { x: 22.0, z: 14.5, baseIntensity: 1.15, color: [0.82, 0.95, 0.98], flickerSeed: 13.7 }
    },
    {
      id: 'bedroom', name: 'MASTER BEDROOM',
      x0: 17, z0: 20, x1: 27, z1: 27,
      floorMat: 'carpet', wallType: 1,
      ceilingLight: { x: 22.0, z: 23.5, baseIntensity: 0.88, color: [1.0, 0.74, 0.5], flickerSeed: 15.3 }
    }
  ];

  // Carve all rooms
  for (var ri = 0; ri < rooms.length; ri++) {
    var rm = rooms[ri];
    carve(rm.x0, rm.z0, rm.x1, rm.z1);
  }

  // --- Interactive Doorways (12 looping connections, zero dead ends) ---
  var doorDefs = [
    { id: 'door_kitchen_hall',     gx: 12, gz: 6,  axis: 'z', openDir:  1 },
    { id: 'door_kitchen_dining',   gx: 6,  gz: 10, axis: 'x', openDir:  1 },
    { id: 'door_dining_hall',      gx: 12, gz: 14, axis: 'z', openDir: -1 },
    { id: 'door_dining_laundry',   gx: 6,  gz: 19, axis: 'x', openDir:  1 },
    { id: 'door_laundry_hall',     gx: 12, gz: 21, axis: 'z', openDir:  1 },
    { id: 'door_laundry_foyer',    gx: 12, gz: 25, axis: 'z', openDir: -1 },
    { id: 'door_living_hall',      gx: 16, gz: 6,  axis: 'z', openDir: -1 },
    { id: 'door_living_bathroom',  gx: 22, gz: 10, axis: 'x', openDir: -1 },
    { id: 'door_bathroom_hall',    gx: 16, gz: 14, axis: 'z', openDir:  1 },
    { id: 'door_bathroom_bedroom', gx: 22, gz: 19, axis: 'x', openDir: -1 },
    { id: 'door_bedroom_hall',     gx: 16, gz: 21, axis: 'z', openDir: -1 },
    { id: 'door_bedroom_foyer',    gx: 16, gz: 25, axis: 'z', openDir:  1 }
  ];

  var doors = [];
  for (var di = 0; di < doorDefs.length; di++) {
    var dd = doorDefs[di];
    grid[dd.gz][dd.gx] = 0;
    doors.push({
      id: dd.id,
      gx: dd.gx,
      gz: dd.gz,
      x: dd.gx + 0.5,
      z: dd.gz + 0.5,
      axis: dd.axis,
      hingeX: dd.axis === 'x' ? dd.gx : dd.gx + 0.5,
      hingeZ: dd.axis === 'x' ? dd.gz + 0.5 : dd.gz,
      width: 1.0,
      height: 2.35,
      open: false,
      openFrac: 0,
      targetFrac: 0,
      openDir: dd.openDir,
      locked: false,
      smashed: false
    });
  }

  // Paint wall types from neighbouring room (priority: hall_wall on spine, else room's wallType)
  function cellInRoom(gx, gz, r) {
    return gx >= r.x0 && gx <= r.x1 && gz >= r.z0 && gz <= r.z1;
  }
  function adjacentToRoom(gx, gz, r) {
    return cellInRoom(gx + 1, gz, r) || cellInRoom(gx - 1, gz, r) ||
           cellInRoom(gx, gz + 1, r) || cellInRoom(gx, gz - 1, r);
  }
  // Order matters so room walls override hall only where appropriate, keeping spine bruised plaster
  var roomPaintOrder = ['kitchen', 'dining', 'laundry', 'living', 'bathroom', 'bedroom',
                        'exit_vestibule', 'foyer', 'hall_north', 'hall_south'];
  var roomById = {};
  for (var k = 0; k < rooms.length; k++) roomById[rooms[k].id] = rooms[k];

  for (var wz = 0; wz < H; wz++) {
    for (var wx = 0; wx < W; wx++) {
      if (grid[wz][wx] === 0) continue;
      var matType = 4;
      for (var p = 0; p < roomPaintOrder.length; p++) {
        var r = roomById[roomPaintOrder[p]];
        if (adjacentToRoom(wx, wz, r)) {
          matType = r.wallType;
        }
      }
      grid[wz][wx] = matType;
    }
  }

  // --- Front Chained Exit Door on North wall z=1, dead center down the hall ---
  grid[1][14] = 6;

  // --- Stormy Night Windows (tile 7) ---
  var windowCells = [
    [13, 1], [15, 1],   // flanking exit door
    [5, 1], [6, 1],     // kitchen north
    [1, 14], [1, 15],   // dining west
    [5, 28], [6, 28],   // laundry south
    [23, 1], [24, 1],   // living north
    [28, 14], [28, 15], // bathroom east
    [22, 28], [23, 28]  // bedroom south
  ];
  for (var wi = 0; wi < windowCells.length; wi++) {
    grid[windowCells[wi][1]][windowCells[wi][0]] = 7;
  }

  // --- Props (multi-part 3D silhouettes; waist-high props hide crouching players!) ---
  // blocksSightLow=true, blocksSightHigh=false => crouching behind hides you from Garfield!
  var props = [
    // KITCHEN (x:2..11, z:2..9) — central island for crouching loops + perimeter appliances
    { id: 'kit_island',   type: 'counter', x: 6.5,  y: 0, z: 5.5, sx: 2.2, sy: 0.88, sz: 1.0, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true,  mat: 'furniture_wood', room: 'kitchen' },
    { id: 'kit_fridge',   type: 'fridge',  x: 2.55, y: 0, z: 2.6, sx: 0.95, sy: 2.05, sz: 0.9, yaw: 0, blocksMove: true, blocksSightHigh: true,  blocksSightLow: true,  mat: 'appliance_metal', room: 'kitchen' },
    { id: 'kit_counter_n',type: 'counter', x: 8.6,  y: 0, z: 2.45, sx: 2.8, sy: 0.88, sz: 0.78, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_wood', room: 'kitchen' },
    { id: 'kit_oven',     type: 'oven',    x: 10.7, y: 0, z: 2.5, sx: 0.86, sy: 0.92, sz: 0.82, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'appliance_metal', room: 'kitchen' },
    { id: 'kit_sink',     type: 'sink',    x: 5.5,  y: 0, z: 2.42, sx: 1.4, sy: 0.88, sz: 0.74, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'porcelain', room: 'kitchen' },
    { id: 'kit_shelf',    type: 'shelf',   x: 2.4,  y: 0, z: 6.2, sx: 0.55, sy: 1.85, sz: 1.6, yaw: 0, blocksMove: true, blocksSightHigh: true,  blocksSightLow: true,  mat: 'furniture_wood', room: 'kitchen' },

    // DINING ROOM (x:2..11, z:11..18) — long oak dining table for stealth cover + chairs + sideboard
    { id: 'din_table',    type: 'table',   x: 6.5,  y: 0, z: 14.5, sx: 3.0, sy: 0.78, sz: 1.15, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_wood', room: 'dining' },
    { id: 'din_chair_n1', type: 'chair',   x: 5.6,  y: 0, z: 13.45, sx: 0.48, sy: 0.92, sz: 0.48, yaw: Math.PI/2, blocksMove: true, blocksSightHigh: false, blocksSightLow: false, mat: 'furniture_wood', room: 'dining' },
    { id: 'din_chair_n2', type: 'chair',   x: 7.4,  y: 0, z: 13.45, sx: 0.48, sy: 0.92, sz: 0.48, yaw: Math.PI/2, blocksMove: true, blocksSightHigh: false, blocksSightLow: false, mat: 'furniture_wood', room: 'dining' },
    { id: 'din_chair_s1', type: 'chair',   x: 5.6,  y: 0, z: 15.55, sx: 0.48, sy: 0.92, sz: 0.48, yaw: -Math.PI/2, blocksMove: true, blocksSightHigh: false, blocksSightLow: false, mat: 'furniture_wood', room: 'dining' },
    { id: 'din_chair_s2', type: 'chair',   x: 7.4,  y: 0, z: 15.55, sx: 0.48, sy: 0.92, sz: 0.48, yaw: -Math.PI/2, blocksMove: true, blocksSightHigh: false, blocksSightLow: false, mat: 'furniture_wood', room: 'dining' },
    { id: 'din_cabinet',  type: 'wardrobe',x: 11.45,y: 0, z: 12.1, sx: 0.65, sy: 1.95, sz: 1.5, yaw: 0, blocksMove: true, blocksSightHigh: true, blocksSightLow: true, mat: 'furniture_wood', room: 'dining' },

    // LAUNDRY CELLAR (x:2..11, z:20..27) — washer, dryer, utility shelf, folding table
    { id: 'lau_washer',   type: 'washer',  x: 2.55, y: 0, z: 21.3, sx: 0.85, sy: 0.98, sz: 0.85, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'appliance_metal', room: 'laundry' },
    { id: 'lau_dryer',    type: 'washer',  x: 2.55, y: 0, z: 22.35, sx: 0.85, sy: 0.98, sz: 0.85, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'appliance_metal', room: 'laundry' },
    { id: 'lau_table',    type: 'table',   x: 6.5,  y: 0, z: 24.0, sx: 1.8, sy: 0.82, sz: 0.95, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_wood', room: 'laundry' },
    { id: 'lau_shelf',    type: 'shelf',   x: 9.8,  y: 0, z: 20.5, sx: 1.8, sy: 1.95, sz: 0.6, yaw: 0, blocksMove: true, blocksSightHigh: true, blocksSightLow: true, mat: 'appliance_metal', room: 'laundry' },
    { id: 'lau_sink',     type: 'sink',    x: 2.5,  y: 0, z: 26.2, sx: 0.78, sy: 0.9, sz: 1.1, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'porcelain', room: 'laundry' },

    // LIVING ROOM (x:17..27, z:2..9) — couch facing CRT TV on East wall, coffee table, bookshelf
    { id: 'liv_couch',    type: 'couch',   x: 20.2, y: 0, z: 5.5, sx: 0.95, sy: 0.88, sz: 2.7, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_fabric', room: 'living' },
    { id: 'liv_coffee',   type: 'table',   x: 23.2, y: 0, z: 5.5, sx: 1.0, sy: 0.52, sz: 1.8, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_wood', room: 'living' },
    { id: 'liv_tvstand',  type: 'tv_stand',x: 27.2, y: 0, z: 5.5, sx: 0.72, sy: 0.72, sz: 1.65, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_wood', room: 'living' },
    { id: 'liv_shelf',    type: 'shelf',   x: 18.2, y: 0, z: 2.45, sx: 1.8, sy: 2.0, sz: 0.55, yaw: 0, blocksMove: true, blocksSightHigh: true, blocksSightLow: true, mat: 'furniture_wood', room: 'living' },
    { id: 'liv_chair',    type: 'chair',   x: 25.4, y: 0, z: 8.2, sx: 0.65, sy: 0.88, sz: 0.65, yaw: -Math.PI*0.75, blocksMove: true, blocksSightHigh: false, blocksSightLow: false, mat: 'furniture_fabric', room: 'living' },

    // BATHROOM (x:17..27, z:11..18) — clawfoot tub, vanity sink, storage cabinet, small table
    { id: 'bat_tub',      type: 'tub',     x: 26.6, y: 0, z: 12.6, sx: 1.15, sy: 0.72, sz: 2.2, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'porcelain', room: 'bathroom' },
    { id: 'bat_sink',     type: 'sink',    x: 19.2, y: 0, z: 11.55, sx: 1.65, sy: 0.86, sz: 0.74, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'porcelain', room: 'bathroom' },
    { id: 'bat_table',    type: 'counter', x: 24.5, y: 0, z: 15.0, sx: 1.35, sy: 0.84, sz: 0.9, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'porcelain', room: 'bathroom' },
    { id: 'bat_shelf',    type: 'shelf',   x: 27.3, y: 0, z: 17.5, sx: 0.55, sy: 1.85, sz: 1.3, yaw: 0, blocksMove: true, blocksSightHigh: true, blocksSightLow: true, mat: 'furniture_wood', room: 'bathroom' },

    // MASTER BEDROOM (x:17..27, z:20..27) — double bed cover, wardrobe, desk/table, chair
    { id: 'bed_bed',      type: 'bed',     x: 26.0, y: 0, z: 22.6, sx: 2.35, sy: 0.72, sz: 2.05, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_fabric', room: 'bedroom' },
    { id: 'bed_wardrobe', type: 'wardrobe',x: 19.1, y: 0, z: 20.55, sx: 1.85, sy: 2.15, sz: 0.72, yaw: 0, blocksMove: true, blocksSightHigh: true, blocksSightLow: true, mat: 'furniture_wood', room: 'bedroom' },
    { id: 'bed_desk',     type: 'table',   x: 24.2, y: 0, z: 26.2, sx: 1.6, sy: 0.76, sz: 0.9, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_wood', room: 'bedroom' },
    { id: 'bed_chair',    type: 'chair',   x: 22.8, y: 0, z: 26.2, sx: 0.52, sy: 0.9, sz: 0.52, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: false, mat: 'furniture_wood', room: 'bedroom' },

    // CENTRAL HALLWAY accent console (leaves x=14 center line 100% unobstructed!)
    { id: 'hall_shelf_n', type: 'shelf',   x: 13.38, y: 0, z: 11.8, sx: 0.45, sy: 1.65, sz: 1.1, yaw: 0, blocksMove: true, blocksSightHigh: false, blocksSightLow: true, mat: 'furniture_wood', room: 'hall_north' }
  ];

  // --- Key Story Objects ---
  var spawn = { x: 14.5, z: 26.0, yaw: -Math.PI / 2 };
  var garfieldSpawn = { x: 4.5, z: 4.5 }; // far NW kitchen corner, distant from foyer
  var exitDoor = { x: 14.5, z: 2.0, gx: 14, gz: 1, faceZ: 1, unlocked: false };

  // Recipe required at the kitchen oven to bake the lasagna (8 total ingredients)
  var recipe = { pasta: 3, tomato: 2, cheese: 2, meat: 1 };
  var recipeOrder = ['pasta', 'tomato', 'cheese', 'meat'];
  var recipeLabels = { pasta: 'PASTA', tomato: 'TOMATO', cheese: 'CHEESE', meat: 'BEEF' };

  // Kitchen oven (matches kit_oven prop)
  var oven = {
    id: 'kit_oven',
    x: 10.7,
    y: 0.92,
    z: 2.5,
    interactX: 10.7,
    interactZ: 3.3,
    room: 'kitchen'
  };

  // 8 Ingredients scattered across the house (state: 'world' | 'carried' | 'deposited')
  var ingredients = [
    { id: 'pasta_1',  type: 'pasta',  label: 'Pasta Sheet', x: 5.7,  y: 0.78, z: 14.5, room: 'dining',   state: 'world' },
    { id: 'pasta_2',  type: 'pasta',  label: 'Pasta Sheet', x: 6.5,  y: 0.82, z: 24.0, room: 'laundry',  state: 'world' },
    { id: 'pasta_3',  type: 'pasta',  label: 'Pasta Sheet', x: 24.2, y: 0.76, z: 26.2, room: 'bedroom',  state: 'world' },
    { id: 'tomato_1', type: 'tomato', label: 'Tomatoes',    x: 6.5,  y: 0.88, z: 5.5,  room: 'kitchen',  state: 'world' },
    { id: 'tomato_2', type: 'tomato', label: 'Tomatoes',    x: 24.5, y: 0.84, z: 15.0, room: 'bathroom', state: 'world' },
    { id: 'cheese_1', type: 'cheese', label: 'Cheese',      x: 7.3,  y: 0.78, z: 14.5, room: 'dining',   state: 'world' },
    { id: 'cheese_2', type: 'cheese', label: 'Cheese',      x: 23.2, y: 0.52, z: 5.5,  room: 'living',   state: 'world' },
    { id: 'meat_1',   type: 'meat',   label: 'Spiced Beef', x: 25.1, y: 0.72, z: 22.6, room: 'bedroom',  state: 'world' }
  ];

  // Legacy empty array kept for safe guards
  var lasagnas = [];

  // 8 Spare Batteries placed on open walkable floor cells for frantic grabs
  var batteries = [
    { id: 'bat_hall',     x: 14.5, y: 0.10, z: 9.5,  room: 'hall_north', taken: false },
    { id: 'bat_hall_s',   x: 14.5, y: 0.10, z: 20.5, room: 'hall_south', taken: false },
    { id: 'bat_kitchen',  x: 3.5,  y: 0.10, z: 8.5,  room: 'kitchen',    taken: false },
    { id: 'bat_dining',   x: 3.5,  y: 0.10, z: 17.5, room: 'dining',     taken: false },
    { id: 'bat_laundry',  x: 9.5,  y: 0.10, z: 26.5, room: 'laundry',    taken: false },
    { id: 'bat_living',   x: 18.5, y: 0.10, z: 8.5,  room: 'living',     taken: false },
    { id: 'bat_bathroom', x: 18.5, y: 0.10, z: 17.5, room: 'bathroom',   taken: false },
    { id: 'bat_bedroom',  x: 19.5, y: 0.10, z: 26.5, room: 'bedroom',    taken: false }
  ];

  // 2 Breaker Boxes mounted cleanly against solid walls facing walkable space
  var breakers = [
    { id: 'breaker_laundry', x: 2.0,  y: 1.4, z: 24.2, normalX: 1, normalZ: 0, room: 'laundry' },
    { id: 'breaker_hall',    x: 13.0, y: 1.4, z: 17.5, normalX: 1, normalZ: 0, room: 'hall_south' }
  ];

  // Creepy Odie Statue in Living Room (turns toward player when off-screen!)
  var odie = { x: 25.5, y: 0, z: 3.2, yaw: Math.PI };

  // Flickering CRT Television resting cleanly on liv_tvstand in Living Room
  var crtTv = { x: 27.15, y: 0.72, z: 5.5, yaw: Math.PI };

  // 6 Wall-Mounted Portraits flush against solid walls facing walkable cells
  var portraits = [
    { x: 16.0, y: 1.65, z: 19.5, normalX: -1, normalZ: 0, assetKey: 'gbody',     corrupted: false }, // hall_south east wall
    { x: 13.0, y: 1.65, z: 10.5, normalX:  1, normalZ: 0, assetKey: 'posterImg', corrupted: false }, // hall_north west wall
    { x: 20.5, y: 1.65, z: 2.0,  normalX:  0, normalZ: 1, assetKey: 'odie',      corrupted: false }, // living north wall
    { x: 2.0,  y: 1.65, z: 12.5, normalX:  1, normalZ: 0, assetKey: 'gbody',     corrupted: false }, // dining west wall
    { x: 28.0, y: 1.65, z: 25.0, normalX: -1, normalZ: 0, assetKey: 'posterImg', corrupted: false }, // bedroom east wall
    { x: 16.0, y: 1.65, z: 27.3, normalX: -1, normalZ: 0, assetKey: 'odie',      corrupted: false }  // foyer east wall
  ];

  // --- Spatial & Collision Helpers ---
  var DEFAULT_ROOM = { id: 'corridor', name: 'DARK HALLWAY', floorMat: 'wood' };

  function getRoomAt(px, pz) {
    var gx = Math.floor(px);
    var gz = Math.floor(pz);
    for (var i = 0; i < rooms.length; i++) {
      var r = rooms[i];
      if (gx >= r.x0 && gx <= r.x1 && gz >= r.z0 && gz <= r.z1) {
        return r;
      }
    }
    return DEFAULT_ROOM;
  }

  function getFloorMat(px, pz) {
    var r = getRoomAt(px, pz);
    return r.floorMat || 'wood';
  }

  function isSolidCell(gx, gz) {
    if (gx < 0 || gz < 0 || gx >= W || gz >= H) return true;
    return grid[gz][gx] !== 0;
  }

  function getDoorAt(gx, gz) {
    for (var i = 0; i < doors.length; i++) {
      if (doors[i].gx === gx && doors[i].gz === gz) return doors[i];
    }
    return null;
  }

  function getDoorHalfExtents(door, thickness) {
    if (door.axis === 'x') {
      return { hx: door.width * 0.5, hz: thickness * 0.5 };
    }
    return { hx: thickness * 0.5, hz: door.width * 0.5 };
  }

  function pointInAABB(px, pz, cx, cz, hx, hz) {
    return px >= cx - hx && px <= cx + hx && pz >= cz - hz && pz <= cz + hz;
  }

  function pointInProp(px, pz, prop, margin) {
    var m = margin || 0;
    var dx = px - prop.x;
    var dz = pz - prop.z;
    if (prop.yaw) {
      var c = Math.cos(-prop.yaw);
      var s = Math.sin(-prop.yaw);
      var lx = dx * c - dz * s;
      var lz = dx * s + dz * c;
      dx = lx;
      dz = lz;
    }
    return Math.abs(dx) <= prop.sx * 0.5 + m && Math.abs(dz) <= prop.sz * 0.5 + m;
  }

  function isWalkableForAI(gx, gz) {
    if (isSolidCell(gx, gz)) return false;
    var cx = gx + 0.5;
    var cz = gz + 0.5;
    for (var i = 0; i < props.length; i++) {
      var p = props[i];
      if (!p.blocksMove) continue;
      // Ignore small chairs that hug table sides? No, block if center clearly overlaps prop footprint.
      if (pointInProp(cx, cz, p, 0.14)) return false;
    }
    return true;
  }

  function pushCircleOutOfAABB(cx, cz, radius, bx, bz, hx, hz) {
    var minX = bx - hx, maxX = bx + hx;
    var minZ = bz - hz, maxZ = bz + hz;
    var closestX = cx < minX ? minX : (cx > maxX ? maxX : cx);
    var closestZ = cz < minZ ? minZ : (cz > maxZ ? maxZ : cz);
    var dx = cx - closestX;
    var dz = cz - closestZ;
    var distSq = dx * dx + dz * dz;
    if (distSq >= radius * radius) {
      return { x: cx, z: cz, hit: false };
    }
    if (distSq > 1e-8) {
      var dist = Math.sqrt(distSq);
      var push = radius - dist;
      return { x: cx + (dx / dist) * push, z: cz + (dz / dist) * push, hit: true };
    }
    // Center inside AABB: push out along shallowest penetration axis
    var penLeft = cx - minX;
    var penRight = maxX - cx;
    var penTop = cz - minZ;
    var penBottom = maxZ - cz;
    var m = Math.min(penLeft, penRight, penTop, penBottom);
    if (m === penLeft) return { x: minX - radius, z: cz, hit: true };
    if (m === penRight) return { x: maxX + radius, z: cz, hit: true };
    if (m === penTop) return { x: cx, z: minZ - radius, hit: true };
    return { x: cx, z: maxZ + radius, hit: true };
  }

  function pushCircleOutOfProp(cx, cz, radius, prop) {
    if (!prop.yaw) {
      return pushCircleOutOfAABB(cx, cz, radius, prop.x, prop.z, prop.sx * 0.5, prop.sz * 0.5);
    }
    var cosN = Math.cos(-prop.yaw);
    var sinN = Math.sin(-prop.yaw);
    var dx = cx - prop.x;
    var dz = cz - prop.z;
    var lx = dx * cosN - dz * sinN;
    var lz = dx * sinN + dz * cosN;
    var res = pushCircleOutOfAABB(lx, lz, radius, 0, 0, prop.sx * 0.5, prop.sz * 0.5);
    if (!res.hit) return { x: cx, z: cz, hit: false };
    var cosP = Math.cos(prop.yaw);
    var sinP = Math.sin(prop.yaw);
    return {
      x: prop.x + (res.x * cosP - res.z * sinP),
      z: prop.z + (res.x * sinP + res.z * cosP),
      hit: true
    };
  }

  function resolveCollisionsPass(x, z, radius) {
    var gx0 = Math.floor(x - radius - 0.1);
    var gx1 = Math.floor(x + radius + 0.1);
    var gz0 = Math.floor(z - radius - 0.1);
    var gz1 = Math.floor(z + radius + 0.1);

    var res;
    // 1. Walls
    for (var gz = gz0; gz <= gz1; gz++) {
      for (var gx = gx0; gx <= gx1; gx++) {
        if (isSolidCell(gx, gz)) {
          res = pushCircleOutOfAABB(x, z, radius, gx + 0.5, gz + 0.5, 0.5, 0.5);
          x = res.x;
          z = res.z;
        }
      }
    }
    // 2. Closed doors (openFrac < 0.65)
    for (var i = 0; i < doors.length; i++) {
      var d = doors[i];
      if (d.openFrac >= 0.65) continue;
      if (Math.abs(x - d.x) > 1.2 || Math.abs(z - d.z) > 1.2) continue;
      var he = getDoorHalfExtents(d, 0.12);
      res = pushCircleOutOfAABB(x, z, radius, d.x, d.z, he.hx, he.hz);
      x = res.x;
      z = res.z;
    }
    // 3. Solid furniture props
    for (var j = 0; j < props.length; j++) {
      var p = props[j];
      if (!p.blocksMove) continue;
      if (Math.abs(x - p.x) > p.sx + p.sz + radius || Math.abs(z - p.z) > p.sx + p.sz + radius) continue;
      res = pushCircleOutOfProp(x, z, radius, p);
      x = res.x;
      z = res.z;
    }
    return { x: x, z: z };
  }

  function resolvePlayerMove(px, pz, nx, nz, radius) {
    var r = (typeof radius === 'number' && radius > 0) ? radius : 0.28;
    var dx = nx - px;
    var dz = nz - pz;
    var dist = Math.sqrt(dx * dx + dz * dz);
    // Sub-step large movements (>0.10m) so slow frames can never tunnel through closed doors or thin props
    var steps = Math.max(1, Math.min(20, Math.ceil(dist / 0.10)));
    var cx = px;
    var cz = pz;
    var sdx = dx / steps;
    var sdz = dz / steps;
    for (var s = 0; s < steps; s++) {
      var stepX = resolveCollisionsPass(cx + sdx, cz, r);
      var stepZ = resolveCollisionsPass(stepX.x, cz + sdz, r);
      var finalPos = resolveCollisionsPass(stepZ.x, stepZ.z, r);
      cx = finalPos.x;
      cz = finalPos.z;
    }
    // Clamp strictly inside house outer bounds
    cx = Math.max(1.0 + r, Math.min(W - 1.0 - r, cx));
    cz = Math.max(1.0 + r, Math.min(H - 1.0 - r, cz));
    return { x: cx, z: cz };
  }

  function hasLineOfSight(x0, z0, x1, z1, targetCrouched) {
    var dx = x1 - x0;
    var dz = z1 - z0;
    var dist = Math.sqrt(dx * dx + dz * dz);
    if (dist < 0.05) return true;
    var step = 0.15;
    var startT = Math.min(0.12, dist * 0.25);
    var endT = Math.max(startT, dist - 0.12);
    var inv = 1 / dist;
    var dirX = dx * inv;
    var dirZ = dz * inv;

    for (var t = startT; t <= endT; t += step) {
      var sx = x0 + dirX * t;
      var sz = z0 + dirZ * t;
      var gx = Math.floor(sx);
      var gz = Math.floor(sz);
      if (isSolidCell(gx, gz)) return false;

      // Closed doors block sight
      for (var i = 0; i < doors.length; i++) {
        var d = doors[i];
        if (d.openFrac >= 0.45) continue;
        if (Math.abs(sx - d.x) > 0.7 || Math.abs(sz - d.z) > 0.7) continue;
        var he = getDoorHalfExtents(d, 0.14);
        if (pointInAABB(sx, sz, d.x, d.z, he.hx, he.hz)) return false;
      }

      // Tall props always block sight; waist-high props block sight when target is crouched
      for (var j = 0; j < props.length; j++) {
        var p = props[j];
        var blocks = p.blocksSightHigh || (targetCrouched && p.blocksSightLow);
        if (!blocks) continue;
        if (Math.abs(sx - p.x) > p.sx + p.sz || Math.abs(sz - p.z) > p.sx + p.sz) continue;
        if (pointInProp(sx, sz, p, 0.0)) return false;
      }
    }
    return true;
  }

  function resetRuntime() {
    for (var i = 0; i < ingredients.length; i++) ingredients[i].state = 'world';
    for (var li = 0; li < lasagnas.length; li++) lasagnas[li].taken = false;
    for (var j = 0; j < batteries.length; j++) batteries[j].taken = false;
    for (var d = 0; d < doors.length; d++) {
      doors[d].open = false;
      doors[d].openFrac = 0;
      doors[d].targetFrac = 0;
      doors[d].locked = false;
      doors[d].smashed = false;
    }
    for (var p = 0; p < portraits.length; p++) portraits[p].corrupted = false;
    exitDoor.unlocked = false;
    odie.yaw = Math.PI;
  }

  // BFS reachability check across the whole house using isWalkableForAI
  function verify() {
    var issues = [];
    var seen = [];
    for (var zz = 0; zz < H; zz++) {
      var r = [];
      for (var xx = 0; xx < W; xx++) r.push(false);
      seen.push(r);
    }

    var sx = Math.floor(spawn.x);
    var sz = Math.floor(spawn.z);
    if (!isWalkableForAI(sx, sz)) {
      issues.push('Spawn cell (' + sx + ',' + sz + ') is not walkable for AI');
    }

    var q = [[sx, sz]];
    seen[sz][sx] = true;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (q.length) {
      var cur = q.shift();
      for (var di = 0; di < 4; di++) {
        var nx = cur[0] + dirs[di][0];
        var nz = cur[1] + dirs[di][1];
        if (nx >= 0 && nx < W && nz >= 0 && nz < H && !seen[nz][nx] && isWalkableForAI(nx, nz)) {
          seen[nz][nx] = true;
          q.push([nx, nz]);
        }
      }
    }

    function isReachableCell(gx, gz) {
      return gz >= 0 && gz < H && gx >= 0 && gx < W && seen[gz][gx];
    }

    function isReachableNear(px, pz, maxDist) {
      var rad = Math.ceil(maxDist);
      var bx = Math.floor(px);
      var bz = Math.floor(pz);
      for (var dz = -rad; dz <= rad; dz++) {
        for (var dx = -rad; dx <= rad; dx++) {
          var cx = bx + dx;
          var cz = bz + dz;
          if (!isReachableCell(cx, cz)) continue;
          var d = Math.hypot((cx + 0.5) - px, (cz + 0.5) - pz);
          if (d <= maxDist) return true;
        }
      }
      return false;
    }

    // Check every door sits on grid=0 and is reachable
    for (var i = 0; i < doors.length; i++) {
      var door = doors[i];
      if (grid[door.gz][door.gx] !== 0) {
        issues.push('Door ' + door.id + ' sits on non-floor tile (' + door.gx + ',' + door.gz + ')');
      }
      if (!isReachableCell(door.gx, door.gz)) {
        issues.push('Door ' + door.id + ' unreachable at (' + door.gx + ',' + door.gz + ')');
      }
    }

    // Check exit door front cell
    if (grid[exitDoor.gz][exitDoor.gx] !== 6) {
      issues.push('Exit door tile mismatch at (' + exitDoor.gx + ',' + exitDoor.gz + ')');
    }
    var exitFrontX = Math.floor(exitDoor.x);
    var exitFrontZ = Math.floor(exitDoor.z);
    if (!isReachableCell(exitFrontX, exitFrontZ)) {
      issues.push('Exit door front cell unreachable at (' + exitFrontX + ',' + exitFrontZ + ')');
    }

    // Check Garfield spawn
    if (!isReachableCell(Math.floor(garfieldSpawn.x), Math.floor(garfieldSpawn.z))) {
      issues.push('Garfield spawn unreachable at (' + garfieldSpawn.x + ',' + garfieldSpawn.z + ')');
    }

    // Check Odie
    if (!isReachableCell(Math.floor(odie.x), Math.floor(odie.z))) {
      issues.push('Odie unreachable at (' + odie.x + ',' + odie.z + ')');
    }

    // Check Breakers (cell in front of normal must be walkable & reachable, wall behind must be solid)
    for (var b = 0; b < breakers.length; b++) {
      var br = breakers[b];
      var fbx = Math.floor(br.x + br.normalX * 0.45);
      var fbz = Math.floor(br.z + br.normalZ * 0.45);
      var wbx = Math.floor(br.x - br.normalX * 0.45);
      var wbz = Math.floor(br.z - br.normalZ * 0.45);
      if (!isSolidCell(wbx, wbz)) {
        issues.push('Breaker ' + br.id + ' not mounted against solid wall');
      }
      if (!isReachableCell(fbx, fbz)) {
        issues.push('Breaker ' + br.id + ' front cell unreachable at (' + fbx + ',' + fbz + ')');
      }
    }

    // Check Portraits mounted flush against solid walls facing walkable space
    for (var pi = 0; pi < portraits.length; pi++) {
      var pt = portraits[pi];
      var pfx = Math.floor(pt.x + pt.normalX * 0.45);
      var pfz = Math.floor(pt.z + pt.normalZ * 0.45);
      var pwx = Math.floor(pt.x - pt.normalX * 0.45);
      var pwz = Math.floor(pt.z - pt.normalZ * 0.45);
      if (!isSolidCell(pwx, pwz)) {
        issues.push('Portrait #' + pi + ' not mounted on solid wall');
      }
      if (isSolidCell(pfx, pfz)) {
        issues.push('Portrait #' + pi + ' faces solid wall');
      }
    }

    // Check Kitchen Oven interaction cell
    var ovx = Math.floor(oven.interactX);
    var ovz = Math.floor(oven.interactZ);
    if (!isReachableCell(ovx, ovz)) {
      issues.push('Oven interaction cell unreachable at (' + ovx + ',' + ovz + ')');
    }

    // Check Ingredients (must be reachable within interaction distance ~1.85m AND not inside a solid wall!)
    for (var ii = 0; ii < ingredients.length; ii++) {
      var ing = ingredients[ii];
      if (isSolidCell(Math.floor(ing.x), Math.floor(ing.z))) {
        issues.push('Ingredient ' + ing.id + ' inside solid wall');
      } else if (!isReachableNear(ing.x, ing.z, 1.85)) {
        issues.push('Ingredient ' + ing.id + ' unreachable at (' + ing.x + ',' + ing.z + ')');
      }
    }

    // Check Batteries (walkable cell directly reachable AND player collision doesn't trap pickup)
    for (var bi = 0; bi < batteries.length; bi++) {
      var bat = batteries[bi];
      var bgx = Math.floor(bat.x);
      var bgz = Math.floor(bat.z);
      if (!isReachableCell(bgx, bgz)) {
        issues.push('Battery ' + bat.id + ' unreachable at (' + bat.x + ',' + bat.z + ')');
      }
      var res = resolvePlayerMove(bat.x, bat.z, bat.x, bat.z, 0.28);
      if (Math.hypot(res.x - bat.x, res.z - bat.z) > 0.35) {
        issues.push('Battery ' + bat.id + ' blocked by player collision');
      }
    }

    return { ok: issues.length === 0, issues: issues };
  }

  return {
    W: W,
    H: H,
    WALL_H: WALL_H,
    grid: grid,
    rooms: rooms,
    spawn: spawn,
    garfieldSpawn: garfieldSpawn,
    exitDoor: exitDoor,
    recipe: recipe,
    recipeOrder: recipeOrder,
    recipeLabels: recipeLabels,
    oven: oven,
    ingredients: ingredients,
    lasagnas: lasagnas,
    batteries: batteries,
    breakers: breakers,
    odie: odie,
    crtTv: crtTv,
    portraits: portraits,
    doors: doors,
    props: props,
    getRoomAt: getRoomAt,
    getFloorMat: getFloorMat,
    isSolidCell: isSolidCell,
    getDoorAt: getDoorAt,
    isWalkableForAI: isWalkableForAI,
    resolvePlayerMove: resolvePlayerMove,
    hasLineOfSight: hasLineOfSight,
    resetRuntime: resetRuntime,
    verify: verify
  };
})();
