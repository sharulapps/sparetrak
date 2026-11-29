// Demo data for a full SpareTrack demo: 100 spare parts, 15 suppliers and ~18 months of IN / OUT.
// All names (company ABC Sdn Bhd, suppliers, people) are made up. Prices are realistic RM estimates.
// Run: node tools/make-demo-data.mjs [today=YYYY-MM-DD]  ->  demo/ABC_SpareTrack_Demo_Data.xlsx
// Import order in the app: Reports > Import Excel Inventory, then Suppliers > Import Excel,
// then Reports > Import Transaction History (all three read this same file).
import XLSX from 'xlsx';
import { mkdirSync } from 'node:fs';

const TODAY = process.argv[2] || new Date().toISOString().slice(0, 10);
const START = addDays(TODAY, -545);           // ~18 months of history
let seed = 20261129;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)];
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));
function addDays(d, n) { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); }
const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 864e5);

// ── Suppliers (fictional) ──
const SUP = [
  ['Delta Bearing & Transmission Sdn Bhd', 'Mr Lim Kok Wai', '012-318 4521', 'sales@deltabearing.example', '3 days', '30 days', 'No. 12, Jalan Perusahaan 3, 40300 Shah Alam, Selangor', 'Bearings, belts, chains, couplings'],
  ['Voltrix Electrical Supply Sdn Bhd', 'Ms Nurul Huda', '016-227 9034', 'order@voltrix.example', '1 week', '30 days', 'Lot 5, Jalan Kemajuan, 41050 Klang, Selangor', 'Fuses, contactors, relays, breakers'],
  ['PneuTech Automation Sdn Bhd', 'Mr Ravi Chandran', '013-664 1290', 'ravi@pneutech.example', '1 week', '30 days', '8, Jalan TPP 5/1, 47100 Puchong, Selangor', 'Cylinders, valves, fittings, FRL'],
  ['HydraForce Engineering Sdn Bhd', 'Mr Tan Boon Hock', '012-905 7713', 'boonhock@hydraforce.example', '2 weeks', '60 days', '22, Jalan Industri 2, 48000 Rawang, Selangor', 'Hydraulic hoses, seals, pumps'],
  ['AquaCut Waterjet Parts Sdn Bhd', 'Mr Faizal Rahman', '017-338 6620', 'faizal@aquacut.example', '4 weeks', '30 days', 'B-3-2, Jalan PJU 1A/3, 47301 Petaling Jaya, Selangor', 'Waterjet pump & cutting head parts (imported)'],
  ['Prima Industrial Hardware Sdn Bhd', 'Ms Chong Mei Ling', '03-5191 4402', 'sales@primahardware.example', '2 days', 'COD', '15, Jalan Utas 15/7, 40200 Shah Alam, Selangor', 'Fasteners, tools, consumables'],
  ['Sensa Controls Sdn Bhd', 'Mr Daniel Ong', '012-771 3058', 'daniel@sensacontrols.example', '2 weeks', '30 days', '3A, Jalan SS13/3E, 47500 Subang Jaya, Selangor', 'Sensors, PLC I/O, encoders'],
  ['Weldmax Robotics Supply Sdn Bhd', 'Mr Azlan Shah', '019-286 4417', 'azlan@weldmax.example', '1 week', '30 days', '9, Jalan Pelabur 23/1, 40000 Shah Alam, Selangor', 'Welding tips, nozzles, torch parts'],
  ['CoolAir Compressor Services Sdn Bhd', 'Mr Kumar Selvam', '012-550 8136', 'service@coolair.example', '1 week', '30 days', '41, Jalan Jasmin 2, 43000 Kajang, Selangor', 'Compressor filters, oil, service kits'],
  ['Lumina Lighting & Facility Sdn Bhd', 'Ms Aida Kamal', '011-2345 6781', 'aida@lumina.example', '3 days', 'COD', '7, Jalan Kenari 5, 47100 Puchong, Selangor', 'Lamps, fans, facility items'],
  ['MoldPro Technical Sdn Bhd', 'Mr Wong Chee Keong', '016-882 0453', 'ck.wong@moldpro.example', '2 weeks', '30 days', '18, Jalan Meranti Jaya 3, 47120 Puchong, Selangor', 'Heater bands, thermocouples, nozzles'],
  ['ConveyTech Systems Sdn Bhd', 'Mr Hafiz Idris', '013-447 2905', 'hafiz@conveytech.example', '2 weeks', '30 days', '2, Jalan Anggerik Vanilla 31/99, 40460 Shah Alam, Selangor', 'Conveyor belts, rollers, sprockets'],
  ['Lubetec Oil & Grease Sdn Bhd', 'Ms Priya Nair', '012-693 5520', 'priya@lubetec.example', '3 days', '30 days', '27, Jalan Sungai Puloh, 42100 Klang, Selangor', 'Lubricants, grease, hydraulic oil'],
  ['PowerDrive Motor & Inverter Sdn Bhd', 'Mr Chan Wai Kit', '017-206 9984', 'waikit@powerdrive.example', '3 weeks', '60 days', '6, Jalan Sepana 15/3, 40200 Shah Alam, Selangor', 'Motors, inverters, gearboxes'],
  ['SafeGuard Safety Products Sdn Bhd', 'Ms Farah Wahid', '019-338 1176', 'farah@safeguard.example', '3 days', 'COD', '11, Jalan Bayu Laut 4/KS09, 41200 Klang, Selangor', 'PPE and safety items'],
];
const S = Object.fromEntries(SUP.map((s, i) => [i, s[0]]));

// ── Parts ──
// [name, code letter, category (machine group), location, unit, unit cost RM, supplier idx, usage]
// usage: {pm:[interval days, machines[]]} regular replacement per machine (feeds Lifespan / PM)
//        {m: average pcs per month}    general consumption
//        {dead:1}                      no OUT for over a year (dead stock)
// end:   'low' | 'zero' | 'near' | 'over' to force a stock status at the end
const M = ['PRESS 01', 'PRESS 02', 'PRESS 03'], INJ = ['IMM 01', 'IMM 02', 'IMM 03', 'IMM 04'], RB = ['ROBOT WELD R1', 'ROBOT WELD R2', 'ROBOT WELD R3'], WJ = ['WATERJET WJ1', 'WATERJET WJ2'];
const P = [
  // Waterjet
  ['WATERJET - SEALING HEAD ASSEMBLY 20481005', 'W', 'WATERJET', 'M1/SL-A01', 'pcs', 2850, 4, { pm: [60, WJ] }, { min: 2, max: 4, end: 'low' }],
  ['WATERJET - ACTUATOR 10177855', 'W', 'WATERJET', 'M1/SL-A01', 'pcs', 1980, 4, { pm: [120, WJ] }, { min: 1, max: 3 }],
  ['WATERJET - ORIFICE ASSY 0.010" 10144513', 'W', 'WATERJET', 'M1/SL-A02', 'pcs', 165, 4, { pm: [21, WJ] }, { min: 6, max: 20 }],
  ['WATERJET - MIXING TUBE 0.030 x 3" 10160590', 'W', 'WATERJET', 'M1/SL-A02', 'pcs', 420, 4, { pm: [35, WJ] }, { min: 4, max: 10, end: 'near' }],
  ['WATERJET - SEAL ASSY PNEU VLV 0.25" 10178978', 'W', 'WATERJET', 'M1/SL-A02', 'pcs', 310, 4, { pm: [75, WJ] }, { min: 2, max: 6 }],
  ['WATERJET - HP CYLINDER SEAL KIT 20453210', 'W', 'WATERJET', 'M1/SL-A03', 'set', 1250, 4, { pm: [90, WJ] }, { min: 2, max: 4 }],
  ['WATERJET - CHECK VALVE BODY 05130887', 'W', 'WATERJET', 'M1/SL-A03', 'pcs', 2400, 4, { m: 0.2 }, { min: 1, max: 2 }],
  ['WATERJET - STEM BV901184 49894207', 'W', 'WATERJET', 'M1/SL-A03', 'pcs', 380, 4, { pm: [100, WJ] }, { min: 2, max: 5 }],
  ['WATERJET - COIL AXEL 1 (304590)', 'W', 'WATERJET', 'M1/SL-A04', 'pcs', 760, 4, { m: 0.25 }, { min: 1, max: 3 }],
  ['WATERJET - ABRASIVE GARNET 80 MESH 25KG', 'W', 'WATERJET', 'M1/SL-B01', 'bag', 95, 4, { m: 14 }, { min: 20, max: 60 }],
  // Press
  ['PRESS - CLUTCH BRAKE LINING SET', 'M', 'PRESS', 'M1/SL-C01', 'set', 3600, 0, { pm: [240, M] }, { min: 1, max: 3, end: 'low' }],
  ['PRESS - DIE CUSHION SEAL KIT', 'H', 'PRESS', 'M1/SL-C01', 'set', 1450, 3, { pm: [180, M] }, { min: 1, max: 3 }],
  ['PRESS - SLIDE GIB LINER', 'M', 'PRESS', 'M1/SL-C02', 'pcs', 880, 0, { dead: 1 }, { min: 0, max: 2 }],
  ['PRESS - OVERLOAD PUMP UNIT', 'H', 'PRESS', 'M1/SL-C02', 'pcs', 5200, 3, { m: 0.05 }, { min: 1, max: 1 }],
  ['PRESS - FLYWHEEL BEARING 22320 CCK/W33', 'M', 'PRESS', 'M1/SL-C03', 'pcs', 2150, 0, { pm: [365, ['PRESS 01', 'PRESS 02']] }, { min: 1, max: 2 }],
  ['PRESS - LUBRICATION PUMP 24V', 'E', 'PRESS', 'M1/SL-C03', 'pcs', 1320, 13, { m: 0.1 }, { min: 1, max: 2 }],
  ['PRESS - LIGHT CURTAIN RECEIVER 600MM', 'E', 'PRESS', 'M1/SL-C04', 'pcs', 3900, 6, { dead: 1 }, { min: 0, max: 1 }],
  ['PRESS - ROTARY CAM SWITCH', 'E', 'PRESS', 'M1/SL-C04', 'pcs', 2750, 6, { m: 0.06 }, { min: 1, max: 1, end: 'zero' }],
  // Injection moulding
  ['IMM - HEATER BAND 220V 800W D60x50', 'E', 'INJECTION', 'M2/SL-D01', 'pcs', 145, 10, { pm: [50, INJ] }, { min: 6, max: 16 }],
  ['IMM - THERMOCOUPLE TYPE J 2M', 'E', 'INJECTION', 'M2/SL-D01', 'pcs', 38, 10, { pm: [40, INJ] }, { min: 8, max: 24 , end: 'near' }],
  ['IMM - NOZZLE TIP 3MM', 'M', 'INJECTION', 'M2/SL-D02', 'pcs', 260, 10, { pm: [120, INJ] }, { min: 2, max: 6 }],
  ['IMM - CHECK RING ASSY 45MM', 'M', 'INJECTION', 'M2/SL-D02', 'set', 1850, 10, { pm: [300, INJ] }, { min: 1, max: 3, end: 'near' }],
  ['IMM - HYDRAULIC FILTER ELEMENT 10 MICRON', 'H', 'INJECTION', 'M2/SL-D03', 'pcs', 115, 3, { pm: [90, INJ] }, { min: 4, max: 12 }],
  ['IMM - MOULD TEMP CONTROLLER PUMP SEAL', 'M', 'INJECTION', 'M2/SL-D03', 'pcs', 210, 10, { m: 0.4 }, { min: 2, max: 5 }],
  ['IMM - SSR 40A 3-32VDC', 'E', 'INJECTION', 'M2/SL-D04', 'pcs', 68, 1, { m: 1.2 }, { min: 4, max: 10 }],
  ['IMM - TEMPERATURE CONTROLLER 48x48', 'E', 'INJECTION', 'M2/SL-D04', 'pcs', 420, 6, { m: 0.2 }, { min: 1, max: 3 }],
  // Robot welding
  ['WELD - CONTACT TIP M6 1.2MM CuCrZr', 'C', 'ROBOT WELD', 'M1/SL-E01', 'pcs', 3.2, 7, { m: 260 }, { min: 200, max: 600 , end: 'near' }],
  ['WELD - GAS NOZZLE 16MM', 'C', 'ROBOT WELD', 'M1/SL-E01', 'pcs', 28, 7, { m: 22 }, { min: 30, max: 80 }],
  ['WELD - TIP HOLDER M6', 'C', 'ROBOT WELD', 'M1/SL-E01', 'pcs', 35, 7, { m: 6 }, { min: 10, max: 30 }],
  ['WELD - TORCH NECK 45° 350A', 'M', 'ROBOT WELD', 'M1/SL-E02', 'pcs', 980, 7, { pm: [150, RB] }, { min: 2, max: 4 }],
  ['WELD - WIRE LINER 3M 1.0-1.2', 'C', 'ROBOT WELD', 'M1/SL-E02', 'pcs', 65, 7, { pm: [45, RB] }, { min: 4, max: 12 }],
  ['WELD - ANTI SPATTER SPRAY 400ML', 'C', 'ROBOT WELD', 'M1/SL-E02', 'can', 18, 7, { m: 20 }, { min: 24, max: 72 }],
  ['WELD - EARTH CLAMP 500A', 'E', 'ROBOT WELD', 'M1/SL-E03', 'pcs', 85, 7, { m: 0.3 }, { min: 2, max: 4 }],
  ['WELD - WIRE FEEDER DRIVE ROLL 1.2', 'M', 'ROBOT WELD', 'M1/SL-E03', 'pcs', 72, 7, { pm: [120, RB] }, { min: 3, max: 8 }],
  ['ROBOT - SERVO MOTOR CABLE 10M', 'E', 'ROBOT WELD', 'M1/SL-E04', 'pcs', 1650, 14, { m: 0.05 }, { min: 1, max: 2 }],
  ['ROBOT - GREASE VIGO RE0 2.5KG', 'C', 'ROBOT WELD', 'M1/SL-E04', 'can', 690, 12, { pm: [180, RB] }, { min: 2, max: 4 }],
  ['ROBOT - TEACH PENDANT CABLE', 'E', 'ROBOT WELD', 'M1/SL-E04', 'pcs', 2300, 14, { dead: 1 }, { min: 0, max: 1, end: 'over' }],
  // Bearings / transmission (all machines)
  ['BEARING 6205-2RS', 'M', 'ALL M/C', 'HQ/SL-F01', 'pcs', 14, 0, { m: 3 }, { min: 6, max: 20 , end: 'near' }],
  ['BEARING 6206-2RS', 'M', 'ALL M/C', 'HQ/SL-F01', 'pcs', 18, 0, { m: 2.2 }, { min: 6, max: 20 }],
  ['BEARING UCP 205 PILLOW BLOCK', 'M', 'CONVEYOR', 'HQ/SL-F02', 'pcs', 48, 0, { m: 1 }, { min: 4, max: 10 , end: 'over' }],
  ['BEARING UCF 206 FLANGE UNIT', 'M', 'CONVEYOR', 'HQ/SL-F02', 'pcs', 56, 0, { m: 0.6 }, { min: 2, max: 8 }],
  ['V-BELT B-52', 'M', 'ALL M/C', 'HQ/SL-F03', 'pcs', 26, 0, { m: 1.5 }, { min: 4, max: 12 }],
  ['V-BELT SPA 1250', 'M', 'COMPRESSOR', 'HQ/SL-F03', 'pcs', 42, 0, { pm: [180, ['COMPRESSOR C1', 'COMPRESSOR C2']] }, { min: 2, max: 6 }],
  ['TIMING BELT HTD 8M-1200-30', 'M', 'CNC', 'HQ/SL-F03', 'pcs', 185, 0, { pm: [210, ['CNC 01', 'CNC 02']] }, { min: 1, max: 3 }],
  ['ROLLER CHAIN RS60 (10FT)', 'M', 'CONVEYOR', 'HQ/SL-F04', 'roll', 145, 0, { m: 0.3 }, { min: 1, max: 4 }],
  ['JAW COUPLING L100 + SPIDER', 'M', 'ALL M/C', 'HQ/SL-F04', 'set', 75, 0, { m: 0.5 }, { min: 2, max: 6 }],
  ['OIL SEAL TC 40x62x8', 'M', 'ALL M/C', 'HQ/SL-F04', 'pcs', 6.5, 0, { m: 2 }, { min: 6, max: 20, end: 'zero' }],
  // Electrical
  ['ELECTRICAL - BUSSMANN 80FE FUSE', 'E', 'ALL M/C', 'M1/SL-G01', 'pcs', 32, 1, { m: 1.2 }, { min: 4, max: 10 }],
  ['ELECTRICAL - BUSSMANN 100ET FUSE', 'E', 'ALL M/C', 'M1/SL-G01', 'pcs', 48, 1, { m: 0.5 }, { min: 3, max: 8 }],
  ['ELECTRICAL - BUSSMANN 63FE FUSE', 'E', 'ALL M/C', 'M1/SL-G01', 'pcs', 26, 1, { m: 1 }, { min: 4, max: 10, end: 'low' }],
  ['ELECTRICAL - CONTACTOR 3P 32A 220VAC', 'E', 'ALL M/C', 'M1/SL-G02', 'pcs', 135, 1, { m: 0.8 }, { min: 3, max: 8 }],
  ['ELECTRICAL - CONTACTOR 3P 65A 220VAC', 'E', 'ALL M/C', 'M1/SL-G02', 'pcs', 310, 1, { m: 0.3 }, { min: 2, max: 4 }],
  ['ELECTRICAL - OVERLOAD RELAY 9-13A', 'E', 'ALL M/C', 'M1/SL-G02', 'pcs', 118, 1, { m: 0.4 }, { min: 2, max: 5 }],
  ['ELECTRICAL - RELAY 24VDC 4C + BASE', 'E', 'ALL M/C', 'M1/SL-G03', 'pcs', 24, 1, { m: 3 }, { min: 10, max: 30 , end: 'zero' }],
  ['ELECTRICAL - POWER SUPPLY 24VDC 5A', 'E', 'ALL M/C', 'M1/SL-G03', 'pcs', 220, 1, { m: 0.25 }, { min: 2, max: 4 }],
  ['ELECTRICAL - PUSH BUTTON E-STOP 22MM', 'E', 'ALL M/C', 'M1/SL-G04', 'pcs', 45, 1, { m: 0.7 }, { min: 4, max: 10 }],
  ['ELECTRICAL - PILOT LAMP LED 24V GREEN', 'E', 'ALL M/C', 'M1/SL-G04', 'pcs', 12, 1, { m: 1.5 }, { min: 6, max: 20 }],
  ['ELECTRICAL - CABLE 2.5MM 3C (100M)', 'E', 'FACILITY', 'M1/SL-G05', 'roll', 620, 1, { m: 0.15 }, { min: 1, max: 3 }],
  ['INVERTER - VFD 3.7KW 400V', 'E', 'CONVEYOR', 'M1/SL-G05', 'pcs', 2450, 13, { m: 0.05 }, { min: 1, max: 2 }],
  ['INVERTER - VFD 7.5KW 400V', 'E', 'COMPRESSOR', 'M1/SL-G05', 'pcs', 4100, 13, { dead: 1 }, { min: 1, max: 1 }],
  ['MOTOR - INDUCTION 2.2KW 4P B3', 'E', 'CONVEYOR', 'HQ/SL-G06', 'pcs', 1350, 13, { m: 0.06 }, { min: 1, max: 2 }],
  ['MOTOR - GEARED 0.75KW 1:30', 'E', 'CONVEYOR', 'HQ/SL-G06', 'pcs', 1880, 13, { m: 0.04 }, { min: 1, max: 1, end: 'zero' }],
  // Sensors
  ['SENSOR - PROXIMITY M12 PNP NO 4MM', 'E', 'ALL M/C', 'M1/SL-H01', 'pcs', 95, 6, { m: 2 }, { min: 6, max: 15 , end: 'near' }],
  ['SENSOR - PROXIMITY M18 PNP NO 8MM', 'E', 'ALL M/C', 'M1/SL-H01', 'pcs', 110, 6, { m: 1.2 }, { min: 4, max: 10 }],
  ['SENSOR - PHOTOELECTRIC DIFFUSE 300MM', 'E', 'CONVEYOR', 'M1/SL-H01', 'pcs', 185, 6, { m: 0.6 }, { min: 2, max: 6 }],
  ['SENSOR - REED SWITCH D-M9B', 'E', 'PNEUMATIC', 'M1/SL-H02', 'pcs', 58, 6, { m: 1.6 }, { min: 6, max: 15 }],
  ['SENSOR - ROTARY ENCODER 1000P/R', 'E', 'PRESS', 'M1/SL-H02', 'pcs', 780, 6, { m: 0.05 }, { min: 1, max: 1 }],
  ['SENSOR - PRESSURE SWITCH 0-10 BAR', 'E', 'COMPRESSOR', 'M1/SL-H02', 'pcs', 160, 6, { m: 0.2 }, { min: 1, max: 3 }],
  ['PLC - DIGITAL INPUT MODULE 16CH', 'E', 'ALL M/C', 'M1/SL-H03', 'pcs', 890, 6, { dead: 1 }, { min: 1, max: 2 }],
  ['PLC - BATTERY CR17335SE 3V', 'E', 'ALL M/C', 'M1/SL-H03', 'pcs', 42, 6, { pm: [365, ['PRESS 01', 'PRESS 02', 'PRESS 03', 'IMM 01']] }, { min: 2, max: 6 }],
  // Pneumatic
  ['PNEUMATIC - PUSH IN FITTING 8MM STRAIGHT', 'P', 'PNEUMATIC', 'M1/SL-J01', 'pcs', 4.5, 2, { m: 10 }, { min: 20, max: 60 }],
  ['PNEUMATIC - PUSH IN FITTING 10MM ELBOW', 'P', 'PNEUMATIC', 'M1/SL-J01', 'pcs', 6.8, 2, { m: 6 }, { min: 15, max: 40 }],
  ['PNEUMATIC - PU TUBE 8MM BLUE (100M)', 'P', 'PNEUMATIC', 'M1/SL-J01', 'roll', 165, 2, { m: 0.4 }, { min: 1, max: 3 }],
  ['PNEUMATIC - SOLENOID VALVE 5/2 24VDC', 'P', 'PNEUMATIC', 'M1/SL-J02', 'pcs', 210, 2, { m: 0.7 }, { min: 2, max: 6 }],
  ['PNEUMATIC - SOLENOID COIL 24VDC', 'P', 'PNEUMATIC', 'M1/SL-J02', 'pcs', 55, 2, { m: 1.2 }, { min: 4, max: 10 }],
  ['PNEUMATIC - CYLINDER 40x100 ISO', 'P', 'PNEUMATIC', 'M1/SL-J02', 'pcs', 340, 2, { m: 0.3 }, { min: 1, max: 4 }],
  ['PNEUMATIC - CYLINDER SEAL KIT 40MM', 'P', 'PNEUMATIC', 'M1/SL-J03', 'set', 48, 2, { m: 0.8 }, { min: 3, max: 8 }],
  ['PNEUMATIC - FRL UNIT 1/2"', 'P', 'PNEUMATIC', 'M1/SL-J03', 'pcs', 460, 2, { m: 0.08 }, { min: 1, max: 2 }],
  ['PNEUMATIC - SPEED CONTROLLER 8MM', 'P', 'PNEUMATIC', 'M1/SL-J03', 'pcs', 32, 2, { m: 1.2 }, { min: 5, max: 12, end: 'over' }],
  // Hydraulic
  ['HYDRAULIC - HOSE 1/2" 2SN x 1M c/w FITTING', 'H', 'HYDRAULIC', 'M1/SL-K01', 'pcs', 135, 3, { m: 0.8 }, { min: 2, max: 6 }],
  ['HYDRAULIC - HOSE 3/4" 2SN x 1.5M c/w FITTING', 'H', 'HYDRAULIC', 'M1/SL-K01', 'pcs', 210, 3, { m: 0.4 }, { min: 2, max: 4 }],
  ['HYDRAULIC - O-RING KIT NBR 382PCS', 'H', 'HYDRAULIC', 'M1/SL-K01', 'box', 145, 3, { m: 0.3 }, { min: 1, max: 3 }],
  ['HYDRAULIC - DIRECTIONAL VALVE 4WE6 24VDC', 'H', 'HYDRAULIC', 'M1/SL-K02', 'pcs', 1150, 3, { m: 0.06 }, { min: 1, max: 2 }],
  ['HYDRAULIC - GEAR PUMP 16CC', 'H', 'HYDRAULIC', 'M1/SL-K02', 'pcs', 1680, 3, { dead: 1 }, { min: 1, max: 1 }],
  ['HYDRAULIC - OIL ISO VG 46 (20L)', 'C', 'HYDRAULIC', 'HQ/SL-K03', 'pail', 260, 12, { m: 2.5 }, { min: 4, max: 12 }],
  // Compressor
  ['COMPRESSOR - AIR FILTER ELEMENT', 'C', 'COMPRESSOR', 'HQ/SL-L01', 'pcs', 185, 8, { pm: [120, ['COMPRESSOR C1', 'COMPRESSOR C2']] }, { min: 2, max: 6 }],
  ['COMPRESSOR - OIL FILTER', 'C', 'COMPRESSOR', 'HQ/SL-L01', 'pcs', 145, 8, { pm: [120, ['COMPRESSOR C1', 'COMPRESSOR C2']] }, { min: 2, max: 6 }],
  ['COMPRESSOR - SEPARATOR ELEMENT', 'C', 'COMPRESSOR', 'HQ/SL-L01', 'pcs', 890, 8, { pm: [365, ['COMPRESSOR C1', 'COMPRESSOR C2']] }, { min: 1, max: 2, end: 'near' }],
  ['COMPRESSOR - SCREW OIL 20L', 'C', 'COMPRESSOR', 'HQ/SL-L02', 'pail', 980, 8, { pm: [240, ['COMPRESSOR C1', 'COMPRESSOR C2']] }, { min: 1, max: 3 }],
  ['COMPRESSOR - AUTO DRAIN VALVE', 'P', 'COMPRESSOR', 'HQ/SL-L02', 'pcs', 360, 8, { m: 0.1 }, { min: 1, max: 2 }],
  // Conveyor
  ['CONVEYOR - PVC BELT 600MM (PER M)', 'M', 'CONVEYOR', 'HQ/SL-M01', 'm', 120, 11, { m: 1.5 }, { min: 5, max: 20 }],
  ['CONVEYOR - CARRIER ROLLER 50x500', 'M', 'CONVEYOR', 'HQ/SL-M01', 'pcs', 65, 11, { m: 1 }, { min: 4, max: 12 }],
  ['CONVEYOR - SPROCKET RS60 15T', 'M', 'CONVEYOR', 'HQ/SL-M01', 'pcs', 88, 11, { m: 0.2 }, { min: 2, max: 4, end: 'over' }],
  // Facility / consumables
  ['FACILITY - LED TUBE T8 18W', 'F', 'FACILITY', 'HQ/SL-N01', 'pcs', 16, 9, { m: 5 }, { min: 15, max: 40 , end: 'near' }],
  ['FACILITY - LED HIGH BAY 150W', 'F', 'FACILITY', 'HQ/SL-N01', 'pcs', 340, 9, { m: 0.3 }, { min: 2, max: 6 }],
  ['FACILITY - VENTILATION FAN 20AQM', 'F', 'FACILITY', 'HQ/SL-N02', 'pcs', 420, 9, { m: 0.15 }, { min: 1, max: 3 }],
  ['GREASE - LITHIUM EP2 (16KG)', 'C', 'ALL M/C', 'HQ/SL-N03', 'pail', 310, 12, { m: 0.6 }, { min: 2, max: 5 , end: 'over' }],
  ['CONSUMABLE - CABLE TIE 300MM (100PCS)', 'C', 'ALL M/C', 'HQ/SL-N03', 'pkt', 9, 5, { m: 6 }, { min: 10, max: 40 }],
  ['CONSUMABLE - CUTTING DISC 4" (25PCS)', 'C', 'ALL M/C', 'HQ/SL-N03', 'box', 45, 5, { m: 2 }, { min: 4, max: 12 }],
  ['SAFETY - CUT RESISTANT GLOVES (12 PAIRS)', 'C', 'FACILITY', 'HQ/SL-N04', 'pkt', 96, 14, { m: 4 }, { min: 6, max: 20 }],
];
if (P.length !== 100) throw new Error('expected 100 parts, got ' + P.length);

const USERS = ['Ahmad Faiz', 'Kumar Raj', 'Lee Wei Ming', 'Siti Aisyah', 'Rahman Yusof', 'Daniel Tan'];
const STORE = 'Nadia (Store)';
const OUT_NOTES = ['Worn out', 'Breakdown', 'Leaking', 'Broken', 'PM replacement', 'Noisy, replaced', 'Damaged', 'Machine stop', 'Abnormal sound', 'Burnt'];
const leadDays = s => ({ '2 days': 2, '3 days': 3, '1 week': 7, '2 weeks': 14, '3 weeks': 21, '4 weeks': 28 }[s] || 7);

let po = 1180;
const parts = [], txns = [];
const counters = {};
for (const [name, L, cat, loc, unit, cost, si, use, lim] of P) {
  counters[L] = (counters[L] || 0) + 1;
  const code = 'MAINT' + L + String(counters[L] * 7 + 3).padStart(5, '0');
  const lead = leadDays(SUP[si][4]);
  // OUT events
  const outs = [];
  if (use.pm) {
    const [iv, machines] = use.pm;
    for (const m of machines) {
      let d = addDays(START, between(0, iv));
      while (daysBetween(d, TODAY) > 0) {
        outs.push({ date: d, qty: 1, machine: m, note: rnd() < 0.6 ? 'PM replacement' : pick(OUT_NOTES) });
        d = addDays(d, Math.max(5, Math.round(iv * (0.8 + rnd() * 0.4))));
      }
    }
  } else if (use.m) {
    // Consumption in batches at fairly regular gaps (+-40%), like a real store
    const per = use.m >= 20 ? between(10, 30) : use.m >= 4 ? between(2, 6) : 1;
    const gap = per * 30 / use.m;
    let d = addDays(START, between(0, Math.round(gap)));
    while (daysBetween(d, TODAY) > 0) {
      outs.push({ date: d, qty: per, machine: '', note: pick(OUT_NOTES) });
      d = addDays(d, Math.max(1, Math.round(gap * (0.6 + rnd() * 0.8))));
    }
  } else if (use.dead) {
    outs.push({ date: addDays(START, between(0, 40)), qty: 1, machine: '', note: 'Breakdown' });
  }
  // Give general-use OUTs a plausible machine where the group has machines
  const groupM = { PRESS: M, INJECTION: INJ, 'ROBOT WELD': RB, WATERJET: WJ, CONVEYOR: ['CONVEYOR LINE 1', 'CONVEYOR LINE 2'], COMPRESSOR: ['COMPRESSOR C1', 'COMPRESSOR C2'], CNC: ['CNC 01', 'CNC 02'] }[cat];
  // Only slow-moving machine parts get a machine (consumables and shared items do not), spread over
  // its own machine group, so only the real PM parts above show a steady replacement pattern.
  if (use.m && use.m < 1 && groupM) { const mc = pick(groupM); outs.forEach(o => { o.machine = mc; }); }
  outs.sort((a, b) => a.date.localeCompare(b.date));

  // Simulate stock: start full; restock to max after lead time when stock reaches min
  let qty = lim.max, pendingIn = null;
  // Reorder point: min + expected use during the lead time (+ margin), so most parts stay OK
  const perDay = use.pm ? use.pm[1].length / use.pm[0] : use.m ? use.m / 30 : 0;
  const reorderAt = Math.min(lim.max - 1, lim.min + Math.ceil(perDay * lead * 1.5) + (lim.min >= 4 ? 1 : 0));
  const events = outs.map(o => ({ ...o, type: 'out' }));
  const ins = [];
  const lowWindow = lim.end === 'low' || lim.end === 'zero' || lim.end === 'near' ? lead + 45 : 0;
  for (const e of events) {
    // receive any restock due before this OUT
    while (pendingIn && pendingIn.date <= e.date) { qty += pendingIn.qty; ins.push(pendingIn); pendingIn = null; }
    if (qty < e.qty) { // emergency purchase: buy before use
      const q = lim.max - qty + e.qty; const d = addDays(e.date, -1);
      ins.push({ type: 'in', date: d < START ? START : d, qty: q, machine: '', note: 'PO-' + (++po) + ' urgent' }); qty += q;
    }
    qty -= e.qty;
    if (!pendingIn && qty <= reorderAt && !(lowWindow && daysBetween(e.date, TODAY) < lowWindow)) {
      const q = Math.max(1, lim.max - qty); pendingIn = { type: 'in', date: addDays(e.date, lead + between(0, 3)), qty: q, machine: '', note: 'PO-' + (++po) + ' received' };
    }
  }
  if (pendingIn && pendingIn.date <= TODAY) { qty += pendingIn.qty; ins.push(pendingIn); }
  // Force the end status for the demo
  const end = lim.end;
  if (end === 'zero' && qty > 0) { events.push({ type: 'out', date: addDays(TODAY, -between(2, 10)), qty, machine: groupM ? pick(groupM) : '', note: 'Breakdown' }); qty = 0; }
  if (end === 'low' && qty > lim.min) { const q = qty - Math.max(0, lim.min - 1); events.push({ type: 'out', date: addDays(TODAY, -between(3, 15)), qty: q, machine: groupM ? pick(groupM) : '', note: 'Breakdown' }); qty -= q; }
  if (end === 'near' && qty >= lim.min && lim.min >= 2) {
    { const q = qty - (lim.min - 1); events.push({ type: 'out', date: addDays(TODAY, -between(3, 12)), qty: q, machine: groupM ? pick(groupM) : '', note: pick(OUT_NOTES) }); qty -= q; }
  }
  if (end === 'over') { const q = lim.max + between(2, 6) - qty; if (q > 0) { ins.push({ type: 'in', date: addDays(TODAY, -between(40, 80)), qty: q, machine: '', note: 'PO-' + (++po) + ' bulk order (price promo)' }); qty += q; } }
  // A few returns (unused part brought back)
  if (!use.pm && !use.dead && rnd() < 0.12 && events.length) { const e = pick(events); if (e.qty >= 1) { ins.push({ type: 'return', date: addDays(e.date, between(1, 5)) > TODAY ? e.date : addDays(e.date, between(1, 5)), qty: 1, machine: e.machine, note: 'Not used, returned' }); qty += 1; } }

  for (const e of [...events, ...ins]) {
    if (e.date > TODAY || e.date < START) continue;
    txns.push({ date: e.date, code, name, type: e.type, qty: e.qty, user: e.type === 'out' ? pick(USERS) : STORE, machine: e.machine || '', note: e.note });
  }
  parts.push({ name, code, cat, loc, unit, qty, min: lim.min, max: lim.max, supplier: SUP[si][0], lead: SUP[si][4], cost });
}

// Sanity: replay from opening stock never goes below 0 and ends at the part qty
for (const p of parts) {
  const t = txns.filter(x => x.code === p.code).sort((a, b) => a.date.localeCompare(b.date) || (a.type === 'out') - (b.type === 'out'));
  const net = t.reduce((s, x) => s + (x.type === 'out' ? -x.qty : x.qty), 0);
  p.opening = p.qty - net;
  if (p.opening < 0) throw new Error('negative opening for ' + p.code);
}
txns.sort((a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code));

// ── Workbook ──
const wb = XLSX.utils.book_new();
const inv = XLSX.utils.aoa_to_sheet([
  ['Part Name', 'Part Code', 'Category', 'Location', 'Unit', 'Current Stock', 'Min Stock', 'Max Stock', 'Supplier', 'Lead Time', 'Unit Cost (RM)'],
  ...parts.map(p => [p.name, p.code, p.cat, p.loc, p.unit, p.qty, p.min, p.max, p.supplier, p.lead, p.cost]),
]);
inv['!cols'] = [{ wch: 46 }, { wch: 14 }, { wch: 13 }, { wch: 12 }, { wch: 6 }, { wch: 13 }, { wch: 10 }, { wch: 10 }, { wch: 38 }, { wch: 10 }, { wch: 14 }];
XLSX.utils.book_append_sheet(wb, inv, 'Inventory');
const sup = XLSX.utils.aoa_to_sheet([['Supplier name *', 'Contact person', 'Phone', 'Email', 'Lead time', 'Payment terms', 'Address', 'Notes'], ...SUP]);
sup['!cols'] = [{ wch: 38 }, { wch: 20 }, { wch: 15 }, { wch: 30 }, { wch: 10 }, { wch: 13 }, { wch: 50 }, { wch: 36 }];
XLSX.utils.book_append_sheet(wb, sup, 'Suppliers');
const tx = XLSX.utils.aoa_to_sheet([['Date', 'Part Code', 'Part Name', 'Type', 'Qty', 'User', 'Machine', 'Note'], ...txns.map(t => [t.date, t.code, t.name, t.type.toUpperCase(), t.qty, t.user, t.machine, t.note])]);
tx['!cols'] = [{ wch: 11 }, { wch: 14 }, { wch: 46 }, { wch: 8 }, { wch: 6 }, { wch: 15 }, { wch: 17 }, { wch: 30 }];
XLSX.utils.book_append_sheet(wb, tx, 'Transactions');
// Same rule as the app: 0 = Low Stock, below min = Near Finish, above max = Over Stock
const statusOf = p => p.qty <= 0 ? 'Low Stock (0)' : p.qty < p.min ? 'Near Finish' : p.max && p.qty > p.max ? 'Over Stock' : 'OK';
const value = parts.reduce((s, p) => s + p.qty * p.cost, 0);
const info = XLSX.utils.aoa_to_sheet([
  ['SpareTrack demo data — ABC Sdn Bhd (fictional company, suppliers and people)'], [''],
  ['What is inside'],
  ['Inventory', parts.length + ' spare parts with stock, min/max, location, supplier, lead time and unit cost'],
  ['Suppliers', SUP.length + ' suppliers with contact person, phone, email, lead time, payment terms, address'],
  ['Transactions', txns.length + ' IN / OUT / RETURN records from ' + START + ' to ' + TODAY + ' (with machine and note)'],
  ['Stock value', 'RM ' + value.toFixed(2)], [''],
  ['How to load it (sign in as admin)'],
  ['1', 'Reports > Import Excel Inventory > choose this file  (reads the first sheet, Inventory)'],
  ['2', 'Suppliers > Import Excel > choose this file  (reads the Suppliers sheet)'],
  ['3', 'Reports > Import Transaction History > choose this file  (reads the Transactions sheet; stock is NOT changed again)'],
  [''],
  ['Notes'],
  ['-', 'Current Stock in Inventory already includes every IN / OUT in Transactions.'],
  ['-', 'Use a company on a paid plan (a trial company is limited to 10 parts).'],
  ['-', 'Parts with regular machine replacements (waterjet, IMM heater bands, compressor filters, welding liners...) fill Part Lifespan and PM Schedule.'],
  ['-', 'Some parts end Low / Near / Out of stock / Over max, and a few have had no OUT for over a year (dead stock), so every report has something to show.'],
]);
info['!cols'] = [{ wch: 14 }, { wch: 110 }];
XLSX.utils.book_append_sheet(wb, info, 'Read me');
mkdirSync('demo', { recursive: true });
const out = 'demo/ABC_SpareTrack_Demo_Data.xlsx';
XLSX.writeFile(wb, out);
const st = {}; parts.forEach(p => { const s = statusOf(p); st[s] = (st[s] || 0) + 1; });
console.log(out, '|', parts.length, 'parts |', SUP.length, 'suppliers |', txns.length, 'transactions | value RM', value.toFixed(2), '|', JSON.stringify(st));
