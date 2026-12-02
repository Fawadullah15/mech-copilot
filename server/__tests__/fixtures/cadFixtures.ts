export function createSteppedShaftStepFixture(): Buffer {
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Stepped Drive Shaft - Industrial Reference Fixture'),'2;1');
FILE_NAME('shaft_stepped.step','2026-11-29T10:00:00',('Quantum MechAI QA'),('Daudsons'),'MechCopilot','SolidWorks 2024','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1 = APPLICATION_CONTEXT('automotive design');
#10 = PRODUCT('Stepped_Drive_Shaft','Stepped Drive Shaft','',(#1));
#11 = PRODUCT_DEFINITION_FORMATION('1','',#10);
#12 = PRODUCT_DEFINITION('design','',#11,#13);
#13 = PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
#20 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#30 = CARTESIAN_POINT('',(0.0, -20.0, -20.0));
#31 = CARTESIAN_POINT('',(200.0, -20.0, -20.0));
#32 = CARTESIAN_POINT('',(200.0, 20.0, -20.0));
#33 = CARTESIAN_POINT('',(0.0, 20.0, 20.0));
#40 = VERTEX_POINT('',#30);
#41 = VERTEX_POINT('',#31);
#42 = VERTEX_POINT('',#32);
#43 = VERTEX_POINT('',#33);
#50 = EDGE_CURVE('',#40,#41,#60,.T.);
#51 = EDGE_CURVE('',#41,#42,#61,.T.);
#52 = ADVANCED_FACE('',(#70),#80,.T.);
#53 = ADVANCED_FACE('',(#71),#81,.T.);
#90 = CLOSED_SHELL('',(#52,#53));
#100 = MANIFOLD_SOLID_BREP('Shaft_Body',#90);
ENDSEC;
END-ISO-10303-21;
`;
  return Buffer.from(step, 'utf8');
}

export function createGearboxAssemblyStepFixture(): Buffer {
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Gearbox Sub-Assembly'),'2;1');
FILE_NAME('gearbox_subassembly.step','2026-11-29T10:00:00',('QA Engineer'),('Daudsons'),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
#1 = APPLICATION_CONTEXT('automotive design');
#10 = PRODUCT('Gearbox_Assembly','','',(#1));
#11 = PRODUCT_DEFINITION_FORMATION('1','',#10);
#12 = PRODUCT_DEFINITION('asm','',#11,#13);
#20 = PRODUCT('Housing_Plate','','',(#1));
#21 = PRODUCT_DEFINITION_FORMATION('1','',#20);
#22 = PRODUCT_DEFINITION('part1','',#21,#13);
#30 = PRODUCT('Drive_Shaft','','',(#1));
#31 = PRODUCT_DEFINITION_FORMATION('1','',#30);
#32 = PRODUCT_DEFINITION('part2','',#31,#13);
#40 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('Housing_Plate-1','','',#12,#22,$);
#41 = NEXT_ASSEMBLY_USAGE_OCCURRENCE('Drive_Shaft-1','','',#12,#32,$);
#50 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
#60 = CARTESIAN_POINT('',(0.0, 0.0, 0.0));
#61 = CARTESIAN_POINT('',(150.0, 120.0, 90.0));
ENDSEC;
END-ISO-10303-21;
`;
  return Buffer.from(step, 'utf8');
}

export function createIgesBracketFixture(): Buffer {
  const pad80 = (content: string, sec: string, num: number) =>
    content.slice(0, 72).padEnd(72, ' ') + sec + String(num).padStart(7, ' ');
  const lines = [
    pad80('Quantum MechAI IGES Mounting Bracket', 'S', 1),
    pad80('1H,,1H;,12Hbracket.igs,10HMechCopilot,7HQA_Team,16,38,6,308,15,', 'G', 1),
    pad80('12Hbracket.igs,1.0,2,2HMM,1,0.01,13H261129.100000,0.001,100.0,', 'G', 2),
    pad80('8HQA_Eng,,11,0,13H261129.100000;', 'G', 3),
    pad80('     110       1       0       1       0       0       0       000000000', 'D', 1),
    pad80('     110       0       0       1       0                               0', 'D', 2),
    pad80('110,0.0,0.0,0.0,100.0,60.0,40.0;                                      1', 'P', 1),
    pad80('S      1G      3D      2P      1', 'T', 1),
  ];
  return Buffer.from(lines.join('\n') + '\n', 'utf8');
}

/**
 * Watertight 80 x 80 x 20 mm flange prism in Binary STL format.
 * Exact volume = 80 * 80 * 20 = 128000 mm^3
 * Exact surface area = 2 * (80*80 + 80*20 + 80*20) = 19200 mm^2
 */
export function createWatertightFlangeBinaryStlFixture(): Buffer {
  const x0 = 0, x1 = 80, y0 = 0, y1 = 80, z0 = 0, z1 = 20;
  const tris: Array<[[number, number, number], [number, number, number], [number, number, number], [number, number, number]]> = [
    // Bottom z0 (normal 0,0,-1)
    [[0, 0, -1], [x0, y0, z0], [x1, y1, z0], [x1, y0, z0]],
    [[0, 0, -1], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
    // Top z1 (normal 0,0,1)
    [[0, 0, 1], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1]],
    [[0, 0, 1], [x0, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    // Front y0 (normal 0,-1,0)
    [[0, -1, 0], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]],
    [[0, -1, 0], [x0, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    // Back y1 (normal 0,1,0)
    [[0, 1, 0], [x0, y1, z0], [x1, y1, z1], [x1, y1, z0]],
    [[0, 1, 0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
    // Left x0 (normal -1,0,0)
    [[-1, 0, 0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
    [[-1, 0, 0], [x0, y0, z0], [x0, y1, z1], [x0, y1, z0]],
    // Right x1 (normal 1,0,0)
    [[1, 0, 0], [x1, y0, z0], [x1, y1, z1], [x1, y0, z1]],
    [[1, 0, 0], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]],
  ];

  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.write('Binary STL Flange 80x80x20mm', 0, 'ascii');
  buf.writeUInt32LE(tris.length, 80);

  tris.forEach(([n, a, b, c], idx) => {
    const off = 84 + idx * 50;
    buf.writeFloatLE(n[0], off);
    buf.writeFloatLE(n[1], off + 4);
    buf.writeFloatLE(n[2], off + 8);
    buf.writeFloatLE(a[0], off + 12);
    buf.writeFloatLE(a[1], off + 16);
    buf.writeFloatLE(a[2], off + 20);
    buf.writeFloatLE(b[0], off + 24);
    buf.writeFloatLE(b[1], off + 28);
    buf.writeFloatLE(b[2], off + 32);
    buf.writeFloatLE(c[0], off + 36);
    buf.writeFloatLE(c[1], off + 40);
    buf.writeFloatLE(c[2], off + 44);
    buf.writeUInt16LE(0, off + 48);
  });

  return buf;
}

export function createBearingHousingObjFixture(): Buffer {
  const obj = `# Bearing Housing OBJ Fixture (60 x 50 x 30 mm)
o Housing_Base
v 0 0 0
v 60 0 0
v 60 50 0
v 0 50 0
v 0 0 30
v 60 0 30
v 60 50 30
v 0 50 30
f 1 3 2
f 1 4 3
f 5 6 7
f 5 7 8
o Cap_Sides
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8
`;
  return Buffer.from(obj, 'utf8');
}

export function createMachinedPlateDxfFixture(): Buffer {
  const dxf = [
    '0', 'SECTION',
    '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1027',
    '9', '$INSUNITS', '70', '4',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'TABLES',
    '0', 'TABLE', '2', 'LAYER',
    '0', 'LAYER', '2', 'OUTLINE', '62', '7', '70', '0',
    '0', 'LAYER', '2', 'HOLES', '62', '1', '70', '0',
    '0', 'ENDTAB',
    '0', 'ENDSEC',
    '0', 'SECTION',
    '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'OUTLINE', '70', '1',
    '10', '0', '20', '0',
    '10', '120', '20', '0',
    '10', '120', '20', '80',
    '10', '0', '20', '80',
    '0', 'CIRCLE', '8', 'HOLES', '10', '15', '20', '15', '40', '5',
    '0', 'CIRCLE', '8', 'HOLES', '10', '105', '20', '15', '40', '5',
    '0', 'TEXT', '8', 'OUTLINE', '10', '10', '20', '90', '40', '4', '1', 'PLATE 120x80mm',
    '0', '3DFACE', '8', 'OUTLINE', '10', '0', '20', '0',
    '0', 'ENDSEC',
    '0', 'EOF',
  ].join('\n');
  return Buffer.from(dxf, 'utf8');
}

export function createCncPocketGcodeFixture(): Buffer {
  const nc = `%
O1001 (POCKET OP10)
G21 G90 G17
T1 M06
S4500 M03
G00 X0 Y0 Z10
G01 Z-5 F200
G01 X50 Y0 F350
G01 X50 Y30
G00 Z25
M05
M30
%
`;
  return Buffer.from(nc, 'utf8');
}

export function createSolidWorksOle2StubFixture(): Buffer {
  const buf = Buffer.alloc(512);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  buf.write('SolidWorks Part Container Stub', 64, 'ascii');
  return buf;
}
