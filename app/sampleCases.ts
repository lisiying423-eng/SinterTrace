import type { LiteratureCase } from "../lib/extractor";

export const sampleCases: LiteratureCase[] = [
  {
    id: "p01",
    target_material: "LiFePO4",
    text: "Vivianite, Li3PO4, LiOH·H2O, and NH4H4PO4 were used as raw materials to prepare five groups of precursors with differing molar ratios of Li:Fe:P (1:1:1, 2:1:1, 3:1:1, 1:1:2, and 1:1:3), designated as samples A1–A5, respectively. For each group, stoichiometric quantities of raw materials were weighed, mixed, and ground for 15 min to achieve homogeneity by mortar. Ascorbic acid, added at 20% of the theoretical LiFePO4 mass, was incorporated into the mixture, followed by an additional 15 min of grinding to produce LiFePO4 precursors, which were subsequently sintered in a tubular furnace in a nitrogen atmosphere at 700 °C for 10 h to obtain the final LiFePO4 cathode material.",
    source: { doi: "10.1038/s41598-025-16378-7", pmcid: "PMC12381087", section: "Materials and methods, Optimization of the conditions for synthesis of LiFePO4 from vivianite", license: "CC BY-NC-ND 4.0" },
  },
  {
    id: "p02",
    target_material: "LiFePO4",
    text: "Using vivianite and Li3PO4 as raw materials, precursors with a fixed Li:Fe:P ratio of 1:1:1 were prepared. As reducing agents we assessed glucose and ascorbic acid. For comparisons of reducing agent efficacy, precursors (samples B1–B5 for glucose and C1–C5 for ascorbic acid) were sintered in N2 at 500, 550, 600, 650, and 700 °C for 10 h.",
    source: { doi: "10.1038/s41598-025-16378-7", pmcid: "PMC12381087", section: "Materials and methods, Effects of reducing agent type and sintering temperature", license: "CC BY-NC-ND 4.0" },
  },
  {
    id: "p03",
    target_material: "LiFePO4",
    text: "Precursors with a Li:Fe:P ratio of 1:1:1, synthesised from vivianite and Li3PO4 using ascorbic acid as a reducing reagent, were placed at five distinct positions within the tubular furnace: left-1, left-2, centre, right-1, and right-2. To assess the positional effects on material properties, sintering was performed at 700 °C for 10 h in N2. Additionally, to evaluate the influence of reducing agent quantity, we examined the effects of ascorbic acid dosages corresponding to 10%, 15%, 20%, and 25% of the theoretical LiFePO4 mass.",
    source: { doi: "10.1038/s41598-025-16378-7", pmcid: "PMC12381087", section: "Materials and methods, Effects of tubular furnace positioning and reducing agent dosage", license: "CC BY-NC-ND 4.0" },
  },
  {
    id: "p04",
    target_material: "CZYbEN-CP",
    text: "The resulting dried co-precipitates powders were calcined at different temperatures (i.e., 800 °C, 1000 °C, and 1250 °C) for 1 h to induce entropy-driven stabilization of either the fluorite-like or bixbyite-like predicted structure. The co-precipitated samples were labelled CZYbEN-CP, CZYbEL-CP, and CNYbEL-CP.",
    source: { doi: "10.3390/ma18112663", pmcid: "PMC12156929", section: "Materials and Methods, Synthesis of high-entropy fluorite/bixbyite oxides", license: "CC BY 4.0" },
  },
  {
    id: "p05",
    target_material: "CZYbEN-CP",
    text: "Both CP and HT as-synthesized HEFO powders were subjected to direct sintering at two different temperatures, i.e., 1200 °C and 1300 °C, to assess their sintering behavior and analyze their microstructural features in view of possible technological applications of thermal barrier coatings.",
    source: { doi: "10.3390/ma18112663", pmcid: "PMC12156929", section: "Materials and Methods, Pellet preparation", license: "CC BY 4.0" },
  },
  {
    id: "p06",
    target_material: "RE-HEOs-CP",
    text: "Figure 7 shows some representative micrographs, taken at different magnifications, of the RE-HEOs-CP sintered at 1300 °C for 3 h, revealing very dense microstructures with very few homogeneously distributed pores in all cases. Notably, Figure 7b, referred to CZYbEN-CP-s1300, shows a sample area of around 150 mm2 with just one visible pore. Thus, the density measurements reported in Table 2 are in perfect agreement with the SEM micrographs.",
    source: { doi: "10.3390/ma18112663", pmcid: "PMC12156929", section: "Results and Discussion", license: "CC BY 4.0" },
  },
];
