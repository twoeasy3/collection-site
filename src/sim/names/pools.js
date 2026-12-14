// Name pools for generated people and team principals (DESIGN.md §3.12).
//
// NAME_POOLS[nat] = { m: string[≥40], f: string[≥40], last: string[≥60], lastF?: string[≥60], adj, name }
//   - nat is an ISO-3166 alpha-2 lowercase code (flag-icons). Covers every code of hub/driverIndex.js
//     COUNTRY_NAMES plus ws, ph, ma, gh, kr (static drivers) and ee, lt (rally / drift weights).
//   - lastF (optional) holds the female surname forms for languages with gendered surnames
//     (Icelandic patronymics, Polish -ska, Czech -ová, Lithuanian -aitė/-ytė/-utė), index-aligned with last.
//   - Pools of countries that share a language are built from a shared family list plus local names.
//     Every name is a generic given/family name; combinations are random, so any resemblance to a real
//     person is accidental. Surnames strongly associated with real racing drivers or team bosses are
//     excluded (see BANNED_SURNAMES, enforced by tests/sim/seed.test.mjs).
//
// Pure ES module, deterministic: all randomness through the passed rng.

import { weightedPick, pick, randInt } from '../rng.js';

const L = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);
const uniq = (...lists) => [...new Set(lists.flat())];

// ---------------------------------------------------------------- language families

const EN_M = L(`James, Oliver, Harry, George, Jack, Thomas, William, Henry, Charlie, Alfie, Freddie, Arthur, Samuel, Joseph,
  Daniel, Benjamin, Edward, Lucas, Max, Leo, Oscar, Ethan, Isaac, Adam, Ryan, Nathan, Luke, Liam, Noah, Mason, Logan, Tyler,
  Jacob, Owen, Callum, Rory, Toby, Elliot, Jamie, Dylan, Connor, Ben, Sam, Matthew, Andrew, Patrick, Robert, Michael,
  Christopher, Alexander, Joel, Reece, Kieran, Aaron, Archie, Felix, Gabriel, Hugo, Miles, Theodore`);
const EN_F = L(`Olivia, Amelia, Isla, Ava, Emily, Sophia, Grace, Lily, Freya, Ella, Mia, Charlotte, Evie, Poppy, Ivy, Isabella,
  Sophie, Chloe, Jessica, Lucy, Hannah, Holly, Ruby, Daisy, Phoebe, Matilda, Imogen, Harriet, Eleanor, Abigail, Megan,
  Rebecca, Katie, Lauren, Ellie, Zara, Georgia, Alice, Rosie, Florence, Beatrice, Martha, Esme, Erin, Naomi, Clara`);
const EN_LAST = L(`Ashby, Barnes, Bennett, Blake, Bradley, Carter, Chapman, Cooper, Dawson, Ellis, Fletcher, Foster, Gibson,
  Graham, Hale, Harding, Hayes, Holloway, Hughes, Hunter, Jarvis, Kendall, Knight, Lawrence, Marsh, Matthews, Mills, Newman,
  Parker, Pearson, Porter, Price, Radcliffe, Reid, Riley, Saunders, Shaw, Sinclair, Spencer, Stanley, Sutton, Thornton,
  Turner, Underwood, Ward, Wells, Whitaker, Wilkins, Winslow, Wood, Wright, Yates, Ashcroft, Bramwell, Calloway, Denholm,
  Everett, Fairbairn, Garside, Hollis, Kingsley, Linfield, Merriman, Oakley, Pembroke, Rowntree, Selwyn, Tolland, Venables,
  Whitfield, Langford, Pickering, Thackeray, Holt`);

const DE_M = L(`Lukas, Leon, Finn, Jonas, Elias, Paul, Felix, Maximilian, Moritz, Niklas, Julian, Tim, Jan, Tobias, Florian,
  Sebastian, Matthias, Stefan, Andreas, Markus, Christian, Philipp, Dominik, Fabian, Kilian, Benedikt, Johannes, Konstantin,
  Valentin, Lennart, Henrik, Malte, Jannik, Torben, Hannes, Lorenz, Severin, Till, Vincent, Anton, Emil, Theo, Clemens, Wendelin`);
const DE_F = L(`Lena, Anna, Hannah, Mia, Emma, Lea, Sophie, Marie, Laura, Julia, Lisa, Katharina, Johanna, Clara, Paula, Greta,
  Ida, Frieda, Mathilda, Charlotte, Luisa, Amelie, Jana, Svenja, Annika, Franziska, Theresa, Miriam, Nele, Carla, Pia,
  Merle, Leonie, Antonia, Helena, Vanessa, Kerstin, Ulrike, Sabine, Ronja, Elisa`);
const DE_LAST = L(`Bauer, Becker, Brandl, Dietrich, Eckert, Engel, Falk, Fink, Frey, Fuchs, Graf, Hahn, Hartmann, Hesse, Hofmann,
  Huber, Jäger, Kaiser, Keller, Klein, Koch, Köhler, Krause, Kuhn, Lang, Lehmann, Lorenz, Maier, Mayr, Möller, Nagel,
  Neumann, Ostermann, Pohl, Reiter, Richter, Roth, Sauer, Schäfer, Scholz, Schreiber, Seidel, Sommer, Stark, Steiner,
  Thiel, Ulrich, Vogel, Voigt, Wagner, Walter, Weber, Weiss, Winkler, Ziegler, Zimmer, Brunner, Gruber, Hollerbach,
  Kessler, Lindner, Pfeiffer, Rademacher, Seiler, Stolz, Wendt, Hagedorn, Auer`);

const FR_M = L(`Lucas, Hugo, Louis, Gabriel, Arthur, Jules, Raphaël, Nathan, Théo, Mathis, Tom, Enzo, Maxime, Antoine,
  Baptiste, Clément, Quentin, Romain, Julien, Nicolas, Alexandre, Thomas, Adrien, Bastien, Florian, Guillaume, Jérôme,
  Laurent, Mathieu, Olivier, Pierre, Rémi, Sébastien, Valentin, Victor, Yann, Corentin, Damien, Fabien, Gaspard, Lucien,
  Marius, Noé, Paul`);
const FR_F = L(`Emma, Jade, Louise, Alice, Chloé, Léa, Manon, Inès, Camille, Juliette, Margaux, Lucie, Zoé, Anaïs, Clara,
  Élise, Mathilde, Pauline, Sarah, Charlotte, Océane, Agathe, Romane, Léonie, Capucine, Céline, Amandine, Aurélie, Hélène,
  Justine, Noémie, Solène, Margot, Maëlys, Elsa, Lou, Lison, Albane, Bérénice, Coralie, Estelle`);
const FR_LAST = L(`Arnaud, Barbier, Benoît, Bertrand, Blanchard, Bonnet, Boucher, Bourgeois, Brun, Carpentier, Chevalier,
  Colin, Dubois, Dufour, Dumont, Durand, Faure, Fontaine, Fournier, Garnier, Gauthier, Gérard, Girard, Guérin, Joly,
  Lacroix, Laurent, Lefèvre, Leroy, Lemaire, Mercier, Meyer, Moreau, Morel, Noël, Perrin, Picard, Renard, Rivière, Robin,
  Roche, Rousseau, Roussel, Simon, Vidal, Vincent, Aubry, Baudin, Chauvet, Delorme, Escoffier, Ferrand, Gilbert, Jacquet,
  Lebrun, Maillard, Pelletier, Rocher, Tessier, Verdier, Marchand, Fabre`);

const ES_M = L(`Alejandro, Daniel, Pablo, Hugo, Álvaro, Adrián, David, Diego, Javier, Mario, Sergio, Marcos, Manuel, Iván,
  Lucas, Martín, Rubén, Jorge, Carlos, Miguel, Raúl, Gonzalo, Íñigo, Unai, Aitor, Asier, Mikel, Gorka, Óscar, Rodrigo,
  Andrés, Joaquín, Nicolás, Tomás, Santiago, Vicente, Ignacio, Guillermo, Emilio, Fernando, Ramón`);
const ES_F = L(`Lucía, Sofía, Martina, María, Paula, Julia, Valeria, Alba, Carla, Noa, Daniela, Elena, Irene, Laura, Marta,
  Sara, Claudia, Andrea, Nerea, Ainhoa, Itziar, Leire, Aitana, Carmen, Rocío, Inés, Beatriz, Pilar, Lorena, Cristina,
  Natalia, Patricia, Raquel, Silvia, Alicia, Begoña, Esther, Miren, Olaya, Ximena, Paloma`);
const ES_LAST = L(`Aguirre, Arrieta, Barrios, Blanco, Bravo, Cabello, Calvo, Cano, Castillo, Cortés, Crespo, Delgado,
  Domínguez, Echeverría, Espinosa, Esteban, Fuentes, Gallego, Garrido, Gil, Herrera, Ibáñez, Iglesias, León, Lozano, Marín,
  Medina, Molina, Montero, Mora, Navarro, Ortega, Pascual, Peña, Prieto, Ramos, Rubio, Salazar, Sanz, Serrano, Soler,
  Toledo, Torres, Vargas, Vega, Velasco, Zamora, Arrizabalaga, Etxeberria, Goikoetxea, Urrutia, Zubizarreta, Olabarri,
  Larrañaga, Mendizábal, Ugarte, Cuevas, Paredes, Robles, Solís, Caballero, Benítez`);

const PT_M = L(`João, Pedro, Tiago, Diogo, Rodrigo, Martim, Afonso, Duarte, Gonçalo, Tomás, Rafael, Miguel, Gustavo,
  Henrique, Lourenço, Bernardo, Salvador, Rui, Nuno, Hugo, André, Bruno, Filipe, Luís, Ricardo, Vasco, Simão, Francisco,
  Guilherme, Leonardo, Mateus, Vítor, Paulo, Fábio, Hélder, Sérgio, Caio, Davi, Enzo, Otávio, Renan, Thiago`);
const PT_F = L(`Maria, Beatriz, Leonor, Matilde, Carolina, Inês, Mariana, Ana, Sofia, Francisca, Joana, Rita, Catarina,
  Margarida, Clara, Raquel, Teresa, Lara, Bianca, Camila, Larissa, Letícia, Luana, Manuela, Fernanda, Gabriela, Isadora,
  Juliana, Lívia, Natália, Rafaela, Valentina, Yasmin, Alícia, Bruna, Daniela, Helena, Lorena, Marta, Vitória`);
const PT_LAST = L(`Almeida, Alves, Antunes, Araújo, Azevedo, Barbosa, Batista, Borges, Brandão, Cardoso, Carvalho, Castro,
  Coelho, Correia, Costa, Cunha, Dias, Duarte, Esteves, Faria, Fernandes, Fonseca, Freitas, Gaspar, Gomes, Guimarães, Lima,
  Lopes, Macedo, Machado, Magalhães, Marques, Martins, Matos, Medeiros, Mendes, Monteiro, Moreira, Morais, Neves, Nogueira,
  Nunes, Oliveira, Pacheco, Pereira, Pinheiro, Pinto, Queirós, Rocha, Sampaio, Santos, Silveira, Soares, Tavares,
  Teixeira, Valente, Vieira, Xavier, Siqueira, Bastos, Rezende, Cabral, Melo`);

const IT_M = L(`Alessandro, Andrea, Antonio, Davide, Edoardo, Emanuele, Enrico, Federico, Filippo, Francesco, Gabriele,
  Giacomo, Giorgio, Giovanni, Giulio, Leonardo, Lorenzo, Luca, Marco, Matteo, Mattia, Michele, Nicola, Paolo, Pietro,
  Riccardo, Roberto, Samuele, Simone, Stefano, Tommaso, Valerio, Vittorio, Alberto, Carlo, Dario, Fabio, Gianluca,
  Massimo, Raffaele, Ettore, Ludovico, Alessio`);
const IT_F = L(`Alessia, Alice, Anna, Arianna, Aurora, Beatrice, Bianca, Camilla, Chiara, Elena, Eleonora, Elisa, Federica,
  Francesca, Gaia, Giada, Ginevra, Giorgia, Giulia, Ilaria, Irene, Laura, Ludovica, Marta, Martina, Matilde, Noemi,
  Rebecca, Sara, Serena, Silvia, Sofia, Valentina, Vittoria, Cecilia, Benedetta, Margherita, Livia, Teresa, Agnese, Costanza`);
const IT_LAST = L(`Amato, Barbieri, Bellini, Benedetti, Bernardi, Bruno, Caputo, Cattaneo, Colombo, Conte, Costa, D'Angelo,
  De Luca, Esposito, Fabbri, Farina, Ferrara, Ferri, Fontana, Galli, Gallo, Gentile, Giordano, Greco, Guerra, Leone,
  Lombardi, Longo, Mancini, Marchetti, Mariani, Martini, Monti, Morelli, Moretti, Neri, Orlando, Palumbo, Parisi,
  Pellegrini, Rinaldi, Rizzo, Romano, Russo, Sala, Santoro, Serra, Silvestri, Testa, Valentini, Villa, Vitale, Zanetti,
  Zanella, Benassi, Cavallari, Draghetti, Ferretti, Lanzani, Montanari, Righetti, Salvetti, Tedeschi, Vianello`);

const NL_M = L(`Daan, Sem, Levi, Lucas, Finn, Milan, Luuk, Bram, Thijs, Jesse, Ruben, Tijn, Stijn, Lars, Niels, Joris, Wouter,
  Sander, Koen, Bas, Pim, Rik, Jeroen, Maarten, Floris, Gijs, Hidde, Jelle, Joost, Mees, Olivier, Pepijn, Quinten, Roel,
  Siem, Teun, Vincent, Willem, Hugo, Jasper, Pieter`);
const NL_F = L(`Emma, Julia, Sophie, Tess, Zoë, Sara, Anna, Eva, Fenna, Lotte, Saar, Noor, Lieke, Fleur, Isa, Roos, Femke,
  Sanne, Anouk, Iris, Linde, Maud, Nina, Esmee, Floor, Jasmijn, Merel, Romy, Sterre, Vera, Yara, Liv, Marit, Ilse, Inge,
  Janneke, Nienke, Renske, Silke, Wietske`);
const NL_LAST = L(`Bakker, Bos, Brouwer, de Boer, de Bruijn, de Graaf, de Groot, de Jong, de Wit, Dekker, Dijkstra, Hendriks,
  Hoekstra, Jansen, Kok, Koster, Kramer, Kuiper, Meijer, Mulder, Peters, Postma, Prins, Schouten, Smit, Smits, Timmermans,
  van Beek, van den Berg, van der Heijden, van der Linden, van der Meer, van Dijk, van Leeuwen, van Wijk, Verbeek,
  Verhoeven, Vermeulen, Visser, Vos, Wijnands, Bosman, Kloosterman, Hofstede, Ruiter, Zwart, Haverkamp, Terpstra,
  Veenstra, Oosterhuis, Bruinsma, Wolters, Nijland, Spijkers, Stam, ter Horst, Groenewegen, Brink, Huisman, Scholten`);

const NORD_M = L(`Erik, Lars, Anders, Johan, Magnus, Henrik, Nils, Oskar, Axel, Emil, Viktor, Elias, Filip, Hugo, Isak, Jakob,
  Linus, Ludvig, Mattias, Olof, Rasmus, Sebastian, Simon, Tobias, Vilhelm, Albin, Gustav, Kasper, Mikkel, Frederik, Mads,
  Søren, Jonas, Sindre, Eirik, Håkon, Sigurd, Torstein, Vegard, Aksel, Ola, Kristoffer, Andreas, Leif, Bjørn, Sven, Jesper`);
const NORD_F = L(`Astrid, Ebba, Elin, Elsa, Freja, Frida, Ida, Ingrid, Johanna, Julia, Karin, Klara, Linnea, Maja, Matilda, Moa,
  Saga, Selma, Signe, Sofia, Stina, Tove, Vera, Wilma, Agnes, Alma, Emilie, Mathilde, Nora, Sigrid, Silje, Synne, Thea,
  Tuva, Hedda, Kaja, Marte, Line, Mette, Karoline, Ronja, Sanna, Liv, Sofie`);
const SE_LAST = L(`Andersson, Berg, Bergström, Björk, Blom, Dahl, Ek, Engström, Gustafsson, Hallberg, Hedlund, Holm, Isaksson,
  Jakobsson, Johansson, Karlsson, Lindberg, Lindgren, Lindqvist, Ljung, Lund, Lundin, Magnusson, Malm, Nilsson, Nordin,
  Nyberg, Olsson, Persson, Sandberg, Sjöberg, Sundqvist, Svensson, Wallin, Wikström, Åberg, Åkesson, Öberg, Ström,
  Hellström, Lindholm, Norberg, Rydberg, Strand, Söderberg, Wennberg, Axelsson, Bengtsson, Ekholm, Fransson, Granlund,
  Hägg, Kjellberg, Lundqvist, Mårtensson, Nordström, Palm, Rosén, Sjöstrand, Westerlund, Kastberg, Sund`);
const NO_LAST = L(`Aas, Bakke, Berge, Bjerke, Dahle, Eide, Fosse, Haugen, Hagen, Halvorsen, Hansen, Hovland, Johnsen, Karlsen,
  Kristiansen, Larsen, Lie, Lunde, Moen, Myhre, Nygaard, Olsen, Pedersen, Rønning, Ruud, Sandvik, Solheim, Strand, Sæther,
  Tangen, Thorsen, Tveit, Vik, Aasen, Brekke, Dalen, Engen, Fjeld, Grønli, Helland, Holmen, Kvam, Lien, Midtbø, Nesse,
  Rød, Sandnes, Skaar, Stene, Strøm, Torp, Vold, Øien, Aune, Furu, Hauge, Langeland, Mjelde, Nordli, Sveen, Teigen, Eriksen`);
const DK_LAST = L(`Andersen, Christensen, Dalsgaard, Damgaard, Frandsen, Frederiksen, Hansen, Holm, Højgaard, Iversen,
  Jakobsen, Jensen, Jepsen, Juhl, Kjær, Lauridsen, Lund, Madsen, Mogensen, Møller, Nielsen, Nørgaard, Olesen, Overgaard,
  Petersen, Poulsen, Rasmussen, Schmidt, Skov, Sørensen, Thomsen, Vestergaard, Winther, Østergaard, Bach, Bang, Brandt,
  Bruun, Dahl, Ebbesen, Fogh, Gregersen, Hald, Hjort, Lykke, Mathiesen, Mortensen, Nygaard, Pallesen, Riis, Steffensen,
  Svendsen, Toft, Vinther, Aagaard, Bundgaard, Kirkegaard, Stampe, Wibergh, Kofoed, Dyrberg, Gram`);

const AR_M = L(`Omar, Youssef, Ahmed, Mohamed, Mahmoud, Karim, Tarek, Amr, Hassan, Hussein, Ali, Mostafa, Khaled, Ibrahim,
  Hamza, Adam, Ziad, Yassin, Marwan, Sherif, Hany, Walid, Sami, Nabil, Rami, Bilal, Anas, Amine, Mehdi, Ayoub, Othmane,
  Reda, Hicham, Rachid, Said, Mounir, Adil, Nizar, Ismail, Zakaria, Soufiane, Yahya`);
const AR_F = L(`Nour, Mariam, Salma, Farida, Malak, Habiba, Jana, Layla, Yasmin, Hana, Aya, Rana, Dina, Mona, Heba, Nadia,
  Amira, Rania, Sara, Nada, Laila, Ines, Imane, Kenza, Khadija, Fatima, Zineb, Hiba, Meryem, Asmae, Ghita, Houda, Leila,
  Loubna, Nawal, Samira, Wafaa, Zahra, Siham, Najwa, Noura`);

const ISL_STEMS = L(`Jóns, Gunnars, Einars, Ólafs, Magnús, Stefáns, Helga, Birgis, Arnars, Davíðs, Egils, Finns, Hauks, Ragnars,
  Snorra, Steinars, Sveins, Tómas, Viktors, Þórs, Ara, Atla, Baldurs, Braga, Gísla, Hannes, Leifs, Kristjáns, Guðmunds,
  Páls, Orra, Loga, Kára, Inga, Ívars, Hrafns, Elvars, Bjarka, Gríms, Halldórs, Hjalta, Jóhanns, Karls, Ketils, Kjartans,
  Óskars, Péturs, Rúnars, Sævars, Sigfús, Skúla, Torfa, Valdimars, Vilhjálms, Þorsteins, Ásgeirs, Benedikts, Bergs,
  Daníels, Eiríks, Friðriks, Gunnlaugs, Hermanns, Ingólfs`);

// Polish / Czech / Lithuanian female surname forms (rules hand-checked against every entry in the lists below).
const plFemale = (s) => (s.endsWith('ski') || s.endsWith('cki') || s.endsWith('zki') ? `${s.slice(0, -1)}a` : s);
const czFemale = (s) => {
  if (s.endsWith('ý')) return `${s.slice(0, -1)}á`;
  if (s.endsWith('ek')) return `${s.slice(0, -2)}ková`;
  if (s.endsWith('a')) return `${s.slice(0, -1)}ová`;
  return `${s}ová`;
};
const ltFemale = (s) => {
  if (s.endsWith('ius')) return `${s.slice(0, -3)}iūtė`;
  if (s.endsWith('us')) return `${s.slice(0, -2)}utė`;
  if (s.endsWith('ys') || s.endsWith('is')) return `${s.slice(0, -2)}ytė`;
  if (s.endsWith('as')) return `${s.slice(0, -2)}aitė`;
  return s;
};

// ---------------------------------------------------------------- per-country pools

const P = {};
const def = (code, name, adj, m, f, last, lastF) => {
  P[code] = { m: uniq(m), f: uniq(f), last: uniq(last), ...(lastF ? { lastF } : {}), adj, name };
};

def('gb', 'Great Britain', 'British', [...EN_M, ...L('Harrison, Alistair, Hamish, Rhys, Dafydd, Euan, Fraser, Gethin')],
  [...EN_F, ...L('Fiona, Rhiannon, Cerys, Morven, Isobel, Kirsty')],
  [...EN_LAST, ...L('Ashworth, Pryce, Lowell, Combe, Fenwick, Hargrove, Kerr, Pearce, Hargreaves, Morgan, Llewellyn, Campbell, Fraser, MacLeod')]);
def('ie', 'Ireland', 'Irish',
  L(`Cian, Oisín, Darragh, Fionn, Conor, Seán, Ciarán, Eoin, Niall, Pádraig, Ruairí, Tadhg, Cathal, Dara, Donal, Colm, Diarmuid,
     Senan, Cormac, Shane, Declan, Ronan, Aidan, Brendan, Kevin, Kieran, Liam, Jack, James, Michael, Patrick, Rory, Daniel,
     Conall, Finn, Odhrán, Tomás, Lorcan, Fiachra, Mark`),
  L(`Aoife, Siobhán, Niamh, Saoirse, Róisín, Caoimhe, Orla, Clodagh, Gráinne, Méabh, Sinéad, Ailbhe, Éabha, Ciara, Aisling,
     Áine, Deirdre, Eimear, Fionnuala, Muireann, Nuala, Sorcha, Úna, Bríd, Emer, Laoise, Clíona, Doireann, Síle, Roisin,
     Grace, Emma, Sarah, Kate, Leah, Molly, Ava, Ellen, Rachel, Hannah`),
  L(`Murphy, Kelly, O'Sullivan, Walsh, O'Brien, Byrne, Ryan, O'Connor, O'Neill, O'Reilly, Doyle, McCarthy, Gallagher, Doherty,
     Kennedy, Lynch, Murray, Quinn, Moore, McLoughlin, O'Carroll, Connolly, O'Connell, Brennan, Burke, Collins, Dunne,
     Fitzgerald, Hayes, Kavanagh, Maguire, Nolan, Power, Regan, Sheehan, Whelan, Fahey, Brady, Cullen, Delaney, Egan, Farrell,
     Galvin, Hegarty, Hennessy, Lennon, Mulcahy, Nagle, Phelan, Rooney, Tierney, Twomey, Coughlan, Donnelly, Flanagan,
     Geraghty, Hogan, Kiely, McNamara, Ó Briain`));
def('us', 'United States', 'American', [...EN_M, ...L('Tyler, Colton, Austin, Hunter, Wyatt, Carter, Brady, Dalton, Garrett, Landon, Cole, Marcus, Dante, Casey')],
  [...EN_F, ...L('Madison, Kayla, Brianna, Savannah, Taylor, Peyton, Hailey, Sadie, Rosa')],
  [...EN_LAST, ...L('Bannister, Whitman, Kowalski, Ramirez, Callahan, Brennan, Gallagher, McAllister, Rhodes, Stanton, Thibodeaux, Sorensen, Okafor, Holbrook, Ostrowski, Nolan, Ruiz')]);
def('ca', 'Canada', 'Canadian', [...EN_M, ...L('Émile, Étienne, Mathis, Félix, Olivier, Gabriel, Samuel, Thomas, Connor, Marco')],
  [...EN_F, ...L('Maëlle, Léa, Rosalie, Florence, Juliette, Holly, Megan, Camille')],
  [...EN_LAST, ...L('Tremblay, Gagnon, Roy, Côté, Bouchard, Morin, Lavoie, Fortin, Gagné, Ouellet, Pelletier, Bélanger, Lévesque, Bergeron, MacDonald, Campbell, MacLeod, Fraser, Girard, Hale, Tallis')]);
def('au', 'Australia', 'Australian', [...EN_M, ...L('Lachlan, Hamish, Angus, Riley, Cooper, Bailey, Mitchell, Brodie, Jett, Kai, Flynn')],
  [...EN_F, ...L('Matilda, Chelsea, Tahlia, Jacinta, Brooke, Kirra, Georgia, Isla')],
  [...EN_LAST, ...L('Doyle, McKenna, O\'Brien, Pratt, Fenn, Carmody, Boyce, Redmond, Hargreaves, Kerrigan, Dunstan, Lockyer, Pearce, Mackenzie, Sutherland')]);
def('nz', 'New Zealand', 'New Zealand', [...EN_M, ...L('Nikau, Tama, Wiremu, Rawiri, Mikaere, Hemi, Ari, Tane, Manaia, Kahu, Rangi, Kane, Reuben')],
  [...EN_F, ...L('Aroha, Mere, Anahera, Moana, Kaia, Ana, Hine, Ngaire, Tui, Awhina, Miriama, Mia')],
  [...EN_LAST, ...L('Ngata, Parata, Tipene, Te Rangi, Walker, Wihongi, Ropata, Hita, Herewini, Tamihana, Manihera, Paewai, Pomare, Rewiti, Kereama, Clarke, Grant, Sutherland')]);
def('za', 'South Africa', 'South African',
  [...L('Kagiso, Thabo, Sipho, Lwazi, Bongani, Themba, Mandla, Pieter, Johan, Wian, Ruan, Jaco, Stefan, Francois, Hendrik, Tumelo, Kabelo, Neo, Lethabo, Siyabonga, Werner, Andile, Sizwe, Tshepo'), ...EN_M.slice(0, 24)],
  [...L('Lerato, Naledi, Thandiwe, Zanele, Nomvula, Palesa, Busisiwe, Anri, Marike, Elsabe, Liezl, Annelie, Refilwe, Nandi, Lindiwe, Mpho, Karabo, Dineo, Zinhle, Mbali'), ...EN_F.slice(0, 24)],
  L(`Botha, Nkosi, van der Merwe, Pretorius, du Plessis, Venter, Coetzee, Steyn, Joubert, Kruger, Fourie, Nel, Smit, Dlamini,
     Ndlovu, Khumalo, Mokoena, Mthembu, Zulu, Mahlangu, Molefe, Sithole, Ngcobo, Radebe, Mabaso, Cele, Naidoo, Pillay,
     Govender, Jacobs, Adams, Hendricks, Mostert, Viljoen, Erasmus, Bezuidenhout, Swanepoel, Olivier, Lombard, Engelbrecht,
     Badenhorst, Cronje, Meyer, Marais, Louw, Potgieter, Theron, Visagie, Maseko, Shabalala, Mkhize, Zwane, Nxumalo,
     Tshabalala, Mathebula, Baloyi, Maluleke, Masilela, Modise, Sibiya`));
def('de', 'Germany', 'German', DE_M, DE_F, [...DE_LAST, ...L('Kroll, Voss, Reinholt, Ahrens, Brandt, Ihle, Kraft')]);
def('at', 'Austria', 'Austrian', [...DE_M, ...L('Alois, Leopold, Florian, Raphael, Simon')], [...DE_F, ...L('Magdalena, Valentina, Viktoria, Nina')],
  [...DE_LAST, ...L('Moser, Mayrhofer, Pichler, Leitner, Eder, Wimmer, Hofer, Gruber, Falkner, Aigner, Lechner, Berger')]);
def('ch', 'Switzerland', 'Swiss', [...DE_M, ...L('Luca, Noé, Gian, Nicola, Reto, Beat, Urs, Jonas, Dario, Loris')],
  [...DE_F, ...L('Selina, Seraina, Nina, Chiara, Ladina, Lena, Noemi, Céline')],
  [...DE_LAST, ...L('Meier, Baumann, Gerber, Zbinden, Rüegg, Brügger, Frischknecht, Zimmermann, Bühler, Egli, Hug, Wyss, Zürcher, Imhof, Favre, Rochat')]);
def('fr', 'France', 'French', FR_M, FR_F, [...FR_LAST, ...L('Aubert, Bonnet, Rey, Lambert, Marchand')]);
def('be', 'Belgium', 'Belgian', [...FR_M.slice(0, 22), ...NL_M.slice(0, 22), ...L('Arne, Wout, Jef, Senne, Lander, Louka')],
  [...FR_F.slice(0, 22), ...NL_F.slice(0, 22), ...L('Fien, Lotte, Jolien, Margaux')],
  [...L(`Peeters, Janssens, Maes, Jacobs, Mertens, Willems, Claes, Goossens, Wouters, De Smet, Dubois, Lambrecht, Vermeulen,
     Verstraete, Desmet, Van Damme, Dupont, Leclercq, Lemmens, Hermans, Michiels, Aerts, Wuyts, Segers, Dewulf, Pauwels,
     Cools, Martens, Vandenberghe, Coppens, Declercq, Renard, Lejeune, Simons, Thys, Smets, Bogaert, Vervoort, Baert,
     Goethals`), ...FR_LAST.slice(0, 24)]);
def('nl', 'Netherlands', 'Dutch', NL_M, NL_F, [...NL_LAST, ...L('Visser, Kuiper, van Dam, Willems')]);
def('es', 'Spain', 'Spanish', ES_M, ES_F, [...ES_LAST, ...L('Doval, Larraz, Oliveras, Salaverri, Alcázar')]);
def('mx', 'Mexico', 'Mexican', [...ES_M, ...L('Emiliano, Santiago, Mateo, Leonardo, Sebastián, Alonso, Diego')],
  [...ES_F, ...L('Valentina, Regina, Renata, Fernanda, Guadalupe, Paloma')],
  [...ES_LAST, ...L('Hernández, Ramírez, Flores, Ochoa, Villanueva, Guerrero, Mendoza, Cervantes, Estrada, Zavala, Villaraz, Vidal, Olvera, Treviño')]);
def('ar', 'Argentina', 'Argentine', [...ES_M, ...L('Thiago, Benjamín, Bautista, Facundo, Agustín, Lautaro, Nicolás')],
  [...ES_F, ...L('Catalina, Florencia, Camila, Agustina, Milagros, Valentina')],
  [...ES_LAST, ...L('Gómez, Ferreyra, Acosta, Godoy, Quiroga, Sosa, Ferraro, Suárez, Bianchi, Rinaldi, Giménez, Aguirre')]);
def('co', 'Colombia', 'Colombian', [...ES_M, ...L('Sebastián, Mateo, Samuel, Esteban, Felipe')],
  [...ES_F, ...L('Valentina, Mariana, Isabella, Luciana, Salomé')],
  [...ES_LAST, ...L('Restrepo, Ospina, Cárdenas, Uribe, Zuluaga, Arango, Jaramillo, Londoño, Quintero, Valencia')]);
def('pe', 'Peru', 'Peruvian', [...ES_M, ...L('Renzo, Piero, Gianfranco, Mateo, Fabrizio')],
  [...ES_F, ...L('Ximena, Valentina, Kiara, Luana, Camila')],
  [...ES_LAST, ...L('Quispe, Huamán, Chávez, Rojas, Salinas, Mamani, Condori, Vilca, Ccori, Tupac')]);
def('cl', 'Chile', 'Chilean', [...ES_M, ...L('Benjamín, Vicente, Agustín, Maximiliano, Cristóbal')],
  [...ES_F, ...L('Catalina, Josefa, Antonia, Florencia, Trinidad')],
  [...ES_LAST, ...L('Contreras, Valenzuela, Fuentealba, Araya, Pizarro, Sepúlveda, Tapia, Cáceres, Núñez, Figueroa')]);
def('pt', 'Portugal', 'Portuguese', PT_M, PT_F, [...PT_LAST, ...L('Ribeiro, Ferreira')]);
def('br', 'Brazil', 'Brazilian', [...PT_M, ...L('Arthur, Heitor, Bernardo, Lorenzo, Murilo, Mateus')],
  [...PT_F, ...L('Ana Beatriz, Naomi, Lorena, Manuela, Heloísa')],
  [...PT_LAST, ...L('Souza, Bianchi, Ferreira, Ribeiro, Barros, Cavalcanti, Assis, Fagundes, Prado, Lacerda')]);
def('it', 'Italy', 'Italian', IT_M, IT_F, IT_LAST);
def('se', 'Sweden', 'Swedish', NORD_M, NORD_F, SE_LAST);
def('no', 'Norway', 'Norwegian', NORD_M, NORD_F, NO_LAST);
def('dk', 'Denmark', 'Danish', NORD_M, NORD_F, DK_LAST);
def('is', 'Iceland', 'Icelandic',
  L(`Jón, Gunnar, Einar, Ólafur, Magnús, Sigurður, Guðmundur, Kristján, Stefán, Helgi, Birgir, Arnar, Bjarki, Davíð, Egill,
     Elvar, Finnur, Grímur, Haukur, Hrafn, Ingi, Ívar, Kári, Logi, Orri, Páll, Ragnar, Snorri, Sölvi, Steinar, Sveinn,
     Tómas, Viktor, Þór, Ari, Atli, Baldur, Bragi, Daði, Gísli, Hannes, Leifur`),
  L(`Anna, Birta, Elín, Embla, Eva, Freyja, Guðrún, Hekla, Helga, Hildur, Inga, Ísold, Katrín, Kristín, Lilja, María,
     Margrét, Ragnheiður, Rakel, Saga, Sara, Sigríður, Sóley, Steinunn, Sunna, Þóra, Una, Valdís, Védís, Ylfa, Ásdís,
     Bryndís, Dagný, Erla, Harpa, Iðunn, Jóhanna, Ólöf, Rósa, Salka, Tinna`),
  ISL_STEMS.map((s) => `${s}son`), ISL_STEMS.map((s) => `${s}dóttir`));
def('fi', 'Finland', 'Finnish',
  L(`Aleksi, Antti, Eero, Eetu, Elias, Henri, Ilari, Jaakko, Janne, Joni, Jukka, Juho, Juuso, Kalle, Lauri, Leevi, Markus,
     Matias, Mikael, Niko, Oskari, Otto, Pekka, Petteri, Rasmus, Sami, Santeri, Tapio, Teemu, Tuomas, Veeti, Ville, Aatu,
     Arttu, Eino, Onni, Väinö, Topias, Lassi, Mikko, Olli`),
  L(`Aino, Aada, Anni, Eevi, Ella, Elli, Emilia, Enni, Helmi, Iida, Inka, Jenna, Kaisa, Katja, Laura, Lotta, Maija, Minna,
     Noora, Oona, Pihla, Riikka, Saara, Sanna, Siiri, Suvi, Tiia, Venla, Veera, Viivi, Aurora, Hanna, Heidi, Henna, Ilona,
     Johanna, Kirsi, Marjut, Outi, Pauliina, Satu, Petra`),
  L(`Ahonen, Anttila, Heikkinen, Heinonen, Hiltunen, Hämäläinen, Jokinen, Järvinen, Kallio, Karjalainen, Kemppainen,
     Kinnunen, Koivisto, Korhonen, Koskinen, Laaksonen, Laitinen, Lehtonen, Leinonen, Lindroos, Mattila, Miettinen,
     Mustonen, Nieminen, Niemi, Ojala, Pesonen, Pitkänen, Rantanen, Räsänen, Saarinen, Salminen, Salonen, Savolainen,
     Seppälä, Turunen, Tuominen, Vainio, Virtanen, Väisänen, Aho, Halonen, Huttunen, Ikonen, Kettunen, Kivelä, Kokkonen,
     Lahtinen, Lampinen, Manninen, Moilanen, Nurmi, Peltonen, Rautio, Ruotsalainen, Sirola, Tikkanen, Uusitalo, Vuorinen,
     Ylönen, Hakala`));
def('ee', 'Estonia', 'Estonian',
  L(`Andres, Andrus, Ott, Kristjan, Karl, Kaspar, Mart, Martin, Markus, Mihkel, Priit, Rasmus, Rein, Siim, Tanel, Taavi,
     Toomas, Tõnis, Urmas, Jaan, Joosep, Juhan, Kalev, Kaur, Lauri, Madis, Margus, Meelis, Raul, Robin, Romet, Sander,
     Silver, Sten, Tarmo, Tiit, Uku, Villem, Aleks, Hannes, Henri`),
  L(`Anu, Birgit, Eliis, Elisabeth, Getter, Grete, Hanna, Helen, Helena, Johanna, Kadri, Kaisa, Karmen, Kati, Kertu,
     Kristiina, Laura, Liis, Liisa, Maarja, Mari, Marju, Merili, Mirjam, Piret, Reet, Riin, Sandra, Signe, Siiri, Sirje,
     Triin, Tuuli, Ülle, Annika, Eva, Katrin, Kerli, Lilian, Meeli, Pille`),
  L(`Tamm, Saar, Sepp, Mägi, Kask, Kukk, Rebane, Ilves, Pärn, Koppel, Lepik, Kuusk, Karu, Oja, Kõiv, Mets, Lepp, Vaher,
     Kivi, Laur, Raud, Põder, Kallas, Org, Allik, Luik, Kaasik, Teder, Paju, Toom, Jõgi, Kruus, Lill, Laas, Peterson, Vares,
     Mölder, Nõmm, Sild, Kangur, Aavik, Arro, Haavel, Jürgens, Kalda, Kirs, Kütt, Lõhmus, Männik, Nurk, Orav, Piir, Remmel,
     Ruus, Soosaar, Uibo, Vaino, Vill, Tuisk, Kuusik`));
const LT_LAST = L(`Kazlauskas, Jankauskas, Petrauskas, Stankevičius, Vasiliauskas, Žukauskas, Butkus, Paulauskas, Urbonas,
  Kavaliauskas, Navickas, Ramanauskas, Savickas, Rimkus, Baranauskas, Šimkus, Sakalauskas, Žilinskas, Lukoševičius,
  Adomaitis, Kairys, Mockus, Balčiūnas, Jonaitis, Petraitis, Kazakevičius, Vaitkus, Gudaitis, Bernotas, Bružas, Čepulis,
  Daukantas, Gintalas, Grigas, Jurkus, Kriaučiūnas, Kubilius, Lapinskas, Lekavičius, Mačiulis, Masiulis, Norkus, Pocius,
  Rudzinskas, Stonkus, Tamošaitis, Valančius, Vitkus, Žemaitis, Andriuškevičius, Bagdonas, Dambrauskas, Jasaitis,
  Juškevičius, Kučinskas, Matulis, Navakas, Pranckus, Steponavičius, Ulevičius, Zubrus`);
def('lt', 'Lithuania', 'Lithuanian',
  L(`Lukas, Matas, Jonas, Dovydas, Nojus, Kajus, Domantas, Mantas, Tomas, Paulius, Mindaugas, Darius, Giedrius, Tadas,
     Andrius, Aurimas, Vytautas, Rokas, Karolis, Justas, Marius, Arnas, Ignas, Simas, Gabrielius, Emilis, Augustas,
     Benediktas, Eimantas, Gintaras, Kęstutis, Linas, Martynas, Povilas, Ramūnas, Saulius, Tautvydas, Žygimantas, Vilius,
     Edgaras`),
  L(`Emilija, Gabija, Austėja, Ugnė, Kamilė, Lėja, Miglė, Rugilė, Viltė, Ieva, Gabrielė, Agnė, Aistė, Dovilė, Eglė, Goda,
     Greta, Indrė, Justė, Karolina, Laura, Lina, Monika, Neringa, Rasa, Rūta, Simona, Skaistė, Urtė, Vaiva, Akvilė, Elzė,
     Ema, Ona, Paulina, Raminta, Saulė, Vakarė, Jurgita, Giedrė`),
  LT_LAST, LT_LAST.map(ltFemale));
const PL_LAST = L(`Nowak, Wiśniewski, Wójcik, Kowalczyk, Kamiński, Zieliński, Szymański, Woźniak, Dąbrowski, Kozłowski,
  Jankowski, Mazur, Wojciechowski, Kwiatkowski, Krawczyk, Kaczmarek, Piotrowski, Grabowski, Zając, Pawłowski, Michalski,
  Król, Wieczorek, Jabłoński, Wróbel, Nowakowski, Majewski, Olszewski, Stępień, Malinowski, Jaworski, Adamczyk, Dudek,
  Nowicki, Pawlak, Górski, Witkowski, Walczak, Sikora, Baran, Rutkowski, Michalak, Szewczyk, Ostrowski, Tomaszewski,
  Pietrzak, Zalewski, Wróblewski, Marciniak, Jasiński, Zawadzki, Bąk, Jakubowski, Sadowski, Duda, Włodarczyk, Wilk,
  Chmielewski, Borkowski, Sokołowski, Szczepański, Sawicki`);
def('pl', 'Poland', 'Polish',
  L(`Jakub, Kacper, Szymon, Filip, Jan, Antoni, Franciszek, Mateusz, Michał, Bartosz, Wojciech, Piotr, Paweł, Tomasz,
     Krzysztof, Marcin, Łukasz, Adrian, Dawid, Damian, Kamil, Maciej, Grzegorz, Rafał, Sebastian, Hubert, Igor, Oskar,
     Patryk, Stanisław, Tymon, Wiktor, Zbigniew, Adam, Dominik, Konrad, Marek, Przemysław, Radosław, Witold, Leon`),
  L(`Zuzanna, Julia, Maja, Zofia, Hanna, Lena, Alicja, Maria, Amelia, Oliwia, Natalia, Wiktoria, Aleksandra, Agnieszka,
     Anna, Barbara, Dorota, Ewa, Gabriela, Iwona, Joanna, Karolina, Katarzyna, Magdalena, Małgorzata, Marta, Monika,
     Patrycja, Paulina, Sylwia, Weronika, Justyna, Kinga, Klaudia, Martyna, Nikola, Roksana, Urszula, Wanda, Jagoda, Ania`),
  PL_LAST, PL_LAST.map(plFemale));
const CZ_LAST = L(`Novák, Svoboda, Novotný, Dvořák, Černý, Procházka, Kučera, Veselý, Horák, Pokorný, Marek, Pospíšil, Hájek,
  Jelínek, Král, Růžička, Beneš, Fiala, Sedláček, Doležal, Zeman, Kolář, Navrátil, Čermák, Urban, Blažek, Kříž, Kovář,
  Bartoš, Vlček, Polák, Musil, Šimek, Konečný, Malý, Holub, Štěpánek, Kadlec, Dušek, Matoušek, Holý, Bureš, Hruška, Mach,
  Janda, Kratochvíl, Tichý, Zelenka, Sýkora, Šťastný, Vacek, Kubíček, Říha, Jirásek, Bláha, Kohout, Mareš, Pešek, Skála,
  Toman, Hubáček, Lukeš, Vávra, Hora`);
def('cz', 'Czechia', 'Czech',
  L(`Jakub, Jan, Tomáš, Matyáš, Adam, Filip, Vojtěch, Ondřej, David, Lukáš, Martin, Petr, Pavel, Jiří, Josef, Karel,
     Michal, Miroslav, Radek, Roman, Stanislav, Šimon, Tadeáš, Vít, Zdeněk, Aleš, Dominik, Daniel, Antonín, Libor, Marek,
     Matěj, Patrik, Richard, Robin, Štěpán, Viktor, Vladimír, Kryštof, Hynek, Bohumil`),
  L(`Tereza, Eliška, Anna, Adéla, Natálie, Karolína, Kristýna, Barbora, Veronika, Lucie, Kateřina, Klára, Markéta,
     Michaela, Nikola, Petra, Simona, Zuzana, Jana, Hana, Lenka, Martina, Monika, Pavla, Šárka, Vendula, Alžběta,
     Dominika, Ema, Johana, Julie, Linda, Magdaléna, Nela, Sofie, Viktorie, Andrea, Denisa, Iveta, Radka, Jitka`),
  CZ_LAST, CZ_LAST.map(czFemale));
def('hu', 'Hungary', 'Hungarian',
  L(`Bence, Máté, Levente, Dominik, Ádám, Dániel, Balázs, Gergő, Péter, Zoltán, László, Tamás, Gábor, Attila, András,
     Csaba, Dávid, Zsolt, Kristóf, Márk, Milán, Olivér, Botond, Benedek, Barnabás, Bálint, Áron, Marcell, Szabolcs,
     Tibor, Viktor, Zsombor, Imre, István, Lajos, Miklós, Ferenc, Sándor, Gyula, Kornél`),
  L(`Hanna, Anna, Jázmin, Luca, Zsófia, Lili, Boglárka, Dorina, Eszter, Fanni, Flóra, Gréta, Ildikó, Judit, Katalin,
     Kinga, Krisztina, Laura, Léna, Nóra, Orsolya, Petra, Réka, Rita, Szandra, Tímea, Vivien, Zita, Zsuzsanna, Adrienn,
     Bianka, Csilla, Dóra, Emese, Enikő, Gabriella, Henrietta, Ilona, Kitti, Melinda, Noémi`),
  L(`Nagy, Kovács, Tóth, Szabó, Horváth, Varga, Kiss, Molnár, Németh, Farkas, Balogh, Papp, Takács, Juhász, Lakatos,
     Mészáros, Oláh, Rácz, Fekete, Szilágyi, Török, Fehér, Gál, Kis, Szűcs, Kocsis, Pintér, Fodor, Szalai, Sipos, Magyar,
     Lukács, Gulyás, Biró, Király, Katona, Jakab, Bogdán, Balog, Boros, Fazekas, Kelemen, Antal, Orosz, Somogyi, Fülöp,
     Veres, Budai, Vincze, Hegedűs, Deák, Pap, Illés, Vass, Bartos, Halász, Csonka, Kardos, Bakó, Ambrus`));
def('jp', 'Japan', 'Japanese',
  L(`Haruto, Ren, Sota, Yuto, Riku, Hinata, Kaito, Daiki, Takumi, Shota, Kenta, Ryota, Yuki, Kenji, Hiroshi, Takeshi,
     Kazuki, Naoki, Tatsuya, Shun, Yamato, Sora, Minato, Itsuki, Haru, Kosuke, Ryo, Tomoya, Yusuke, Daisuke, Masato, Akira,
     Koji, Shinji, Tetsuya, Hayato, Kei, Ryusei, Taiga, Asahi, Jun`),
  L(`Yui, Hina, Mei, Sakura, Aoi, Rin, Akari, Miyu, Yuna, Haruka, Nanami, Mio, Saki, Ayaka, Misaki, Natsuki, Riko, Kanon,
     Hana, Emi, Kaori, Yuka, Ai, Mai, Nao, Rina, Shiori, Chihiro, Kana, Momoka, Kokona, Tsumugi, Himari, Koharu, Mizuki,
     Sayaka, Asuka, Megumi, Erika, Ayane`),
  L(`Takahashi, Tanaka, Watanabe, Ito, Yamamoto, Nakamura, Kato, Yoshida, Yamada, Sasaki, Yamaguchi, Matsumoto, Inoue,
     Kimura, Hayashi, Shimizu, Yamazaki, Mori, Abe, Ikeda, Hashimoto, Ishikawa, Ogawa, Fujita, Okada, Goto, Hasegawa,
     Murakami, Kondo, Ishii, Sakamoto, Endo, Aoki, Fujii, Nishimura, Fukuda, Ota, Miura, Fujiwara, Okamoto, Matsuda,
     Nakagawa, Nakano, Harada, Ono, Tamura, Takeuchi, Kaneko, Wada, Nakayama, Ishida, Ueda, Morita, Hara, Shibata, Sakai,
     Kudo, Yokoyama, Miyazaki, Uchida, Takagi, Ando, Ohno, Maruyama, Imai, Takada, Osato, Kaneda, Tachibana, Sasaki, Ikeda`));
def('cn', 'China', 'Chinese',
  L(`Wei, Hao, Jun, Lei, Ming, Tao, Bo, Feng, Gang, Hui, Jian, Kai, Liang, Long, Peng, Qiang, Rui, Shuai, Tian, Xin, Yong,
     Haoran, Yuxuan, Zihan, Junjie, Haoyu, Zimo, Yichen, Jiahao, Mingxuan, Tianyi, Zhiyuan, Weijie, Shengli, Jinhai, Wenbo,
     Zhihao, Yifan, Chenxi, Bowen, Jiaming`),
  L(`Fang, Hua, Jing, Lin, Mei, Na, Ping, Qing, Xia, Xiu, Yan, Ying, Yun, Lan, Hong, Juan, Min, Ning, Shu, Ting, Xue, Yue,
     Yuxin, Zixuan, Yutong, Xinyi, Jiayi, Shiyu, Ruoxi, Mengyao, Siyu, Yiting, Wanting, Huiling, Xiaoling, Meiling,
     Shuang, Jiaqi, Lihua, Xiaomei, Yanan`),
  L(`Wang, Li, Zhang, Liu, Chen, Yang, Huang, Zhao, Wu, Xu, Sun, Ma, Zhu, Hu, Guo, He, Lin, Gao, Luo, Zheng, Liang, Xie,
     Song, Tang, Han, Feng, Deng, Cao, Peng, Zeng, Xiao, Tian, Dong, Pan, Yuan, Cai, Jiang, Yu, Du, Ye, Cheng, Su, Lü, Ding,
     Ren, Lu, Yao, Shen, Zhong, Cui, Tan, Fan, Liao, Shi, Jin, Jia, Xia, Fu, Zou, Xiong, Bai, Meng, Qin, Qiu, Hou`));
def('kr', 'South Korea', 'South Korean',
  L(`Min-jun, Seo-jun, Do-yun, Ye-jun, Si-woo, Ha-jun, Ji-ho, Jun-seo, Hyun-woo, Ji-hoon, Sung-min, Dong-hyun, Jae-won,
     Tae-yang, Woo-jin, Jin-woo, Sang-hoon, Young-ho, Kyung-soo, Joon-young, Seung-ho, Jae-hyun, Min-ho, Tae-hoon,
     Hyun-jun, Ji-sung, Yoon-ho, Eun-woo, Gun-woo, Han-gyeol, Jeong-woo, Seok-jin, Kang-min, Chan-woo, Do-hyun, Sang-woo,
     Ho-jin, In-ho, Dae-ho, Kwang-soo`),
  L(`Seo-yeon, Ji-woo, Ha-eun, Seo-yun, Min-seo, Ji-yoo, Chae-won, Su-ah, Ji-min, Yu-na, Ye-eun, Da-eun, Soo-jin, Hye-jin,
     Eun-ji, Ji-hye, Min-ji, Yeon-woo, Su-bin, Na-yeon, Ga-eun, Hae-won, So-yeon, Ye-jin, Ah-young, Bo-ra, Da-hye, Eun-bi,
     Hee-jin, Ji-eun, Mi-rae, Seul-gi, So-hee, Yoo-jin, Hyo-jin, Jae-eun, Ha-rin, Seo-ah, Yun-seo, Ari, Bom`),
  L(`Kim, Lee, Park, Choi, Jung, Kang, Cho, Yoon, Jang, Lim, Han, Oh, Seo, Shin, Kwon, Hwang, Ahn, Song, Jeon, Hong, Yoo,
     Ko, Moon, Yang, Son, Bae, Baek, Heo, Nam, Shim, Noh, Ha, Kwak, Sung, Cha, Joo, Woo, Koo, Min, Ryu, Na, Jin, Ji, Eom,
     Chae, Won, Chun, Bang, Gong, Hyun, Ham, Byun, Yeom, Yeo, Choo, Do, Seok, Pyo, Myung, Geum, Ok, Yook, Maeng`));
def('in', 'India', 'Indian',
  L(`Aarav, Arjun, Vihaan, Aditya, Vivaan, Krishna, Sai, Reyansh, Ayaan, Ishaan, Kabir, Rohan, Rahul, Vikram, Karan,
     Siddharth, Nikhil, Pranav, Ankit, Varun, Akash, Dev, Harsh, Kunal, Manish, Naveen, Pradeep, Rajesh, Sanjay, Suresh,
     Tarun, Vijay, Yash, Abhinav, Dhruv, Gaurav, Jai, Lakshya, Neel, Om, Parth`),
  L(`Aadhya, Ananya, Diya, Pari, Saanvi, Aanya, Myra, Ira, Kavya, Priya, Riya, Sneha, Pooja, Neha, Anjali, Divya, Isha,
     Kriti, Meera, Nisha, Shreya, Tanvi, Aditi, Bhavna, Deepika, Gauri, Jhanvi, Lavanya, Mansi, Nandini, Radhika, Sakshi,
     Tara, Vaani, Zoya, Aisha, Simran, Harleen, Mehak, Navya, Ritika`),
  L(`Sharma, Verma, Gupta, Singh, Kumar, Patel, Shah, Mehta, Joshi, Desai, Reddy, Rao, Nair, Menon, Pillai, Iyer, Iyengar,
     Krishnan, Chopra, Kapoor, Malhotra, Khanna, Bhatia, Sethi, Arora, Bansal, Agarwal, Jain, Saxena, Mishra, Pandey,
     Tiwari, Dubey, Chauhan, Rathore, Thakur, Yadav, Kulkarni, Deshpande, Patil, Gaikwad, Naidu, Chatterjee, Banerjee,
     Mukherjee, Ghosh, Bose, Das, Sen, Dutta, Bhattacharya, Sinha, Prasad, Shetty, Hegde, Kamath, Bhat, Gill, Sandhu,
     Dhillon, Grewal, Sidhu, Ahluwalia, Chandran, Kaur`));
def('eg', 'Egypt', 'Egyptian', AR_M, AR_F,
  L(`Hassan, Mansour, Farouk, Saleh, Fahmy, Gamal, Ibrahim, Kamal, Mahmoud, Mostafa, Nasser, Ragab, Sabry, Samir, Shaker,
     Taha, Wahba, Zaki, Abdelrahman, Abdelaziz, Badawi, Darwish, El-Masry, El-Sayed, Fathy, Ghanem, Hamdy, Helmy, Hosny,
     Khalil, Lotfy, Mekky, Morsy, Naguib, Osman, Rashad, Refaat, Sharaf, Shawky, Soliman, Tawfik, Youssef, Zaher, Ashour,
     Bakr, Eid, Fouad, Galal, Hafez, Hegazy, Ismail, Kassem, Maher, Nour, Radwan, Salem, Sobhy, Wagdy, Yassin, Zidan, Amer`));
def('ma', 'Morocco', 'Moroccan', [...AR_M, ...L('Youssef, Anass, Ilyas, Mehdi, Yanis')], [...AR_F, ...L('Lina, Rim, Chaimae, Salma')],
  L(`Alaoui, Amrani, Bennani, Benjelloun, Berrada, Chraibi, El Idrissi, Fassi, Filali, Guessous, Hajji, Idrissi, Kabbaj,
     Lahlou, Lamrani, Mansouri, Naciri, Ouazzani, Rachidi, Sebti, Squalli, Tazi, Bouzid, Cherkaoui, Daoudi, El Amrani,
     Benali, Benkirane, Bouazza, Chaoui, El Fassi, Essaidi, Ghazi, Hamdouchi, Jaidi, Kettani, Laraki, Marzouki, Mernissi,
     Nejjar, Othmani, Raji, Saidi, Talbi, Yacoubi, Zerouali, Ait Ali, Bakkali, Belhaj, Bouhaddou, Dahbi, El Khatib,
     Haddad, Jabri, Karimi, Lazrak, Moussaoui, Naji, Ouali, Sabri, Touimi, Zahiri`));
def('ke', 'Kenya', 'Kenyan',
  L(`Brian, Kevin, Dennis, Collins, Felix, Victor, Eric, Peter, John, Samuel, Daniel, David, James, Joseph, Kibet, Kiprono,
     Baraka, Juma, Jabari, Musa, Bakari, Faraji, Hamisi, Jelani, Emmanuel, Gideon, Moses, Isaac, Stephen, Patrick, Martin,
     Charles, Kelvin, Ian, Tobias, Amos, Elijah, Wycliffe, Duncan, Cyrus`),
  L(`Faith, Grace, Mercy, Joy, Esther, Ruth, Agnes, Caroline, Diana, Eunice, Gladys, Irene, Janet, Lilian, Lucy, Mary,
     Nancy, Purity, Sharon, Winnie, Wanjiku, Akinyi, Achieng, Atieno, Chebet, Nyambura, Wairimu, Njeri, Muthoni, Imani,
     Zawadi, Neema, Halima, Zuri, Makena, Nekesa, Awino, Wambui, Nafula, Wanjiru`),
  L(`Kamau, Mwangi, Otieno, Odhiambo, Ochieng, Kiprop, Kipchumba, Kiptoo, Kibet, Cheruiyot, Kiprono, Rotich, Koech, Kirui,
     Langat, Mutai, Ngugi, Njoroge, Kariuki, Wanjala, Wafula, Simiyu, Barasa, Nyongesa, Wekesa, Omondi, Onyango, Ouma,
     Owino, Okoth, Mutua, Musyoka, Kioko, Mutiso, Wambua, Njuguna, Gitau, Macharia, Muriuki, Kimani, Maina, Ndungu,
     Githinji, Waweru, Chege, Karanja, Nyaga, Muthomi, Mugo, Kinyua, Mbugua, Juma, Abdi, Mohamud, Lokuruka, Ekiru, Lomuria,
     Kiplagat, Bett, Chepkwony, Sang, Tanui, Muthoni`));
def('gh', 'Ghana', 'Ghanaian',
  L(`Kwame, Kofi, Kwabena, Kwaku, Yaw, Kojo, Kwesi, Kobina, Ebo, Fiifi, Nana, Kweku, Emmanuel, Samuel, Daniel, Isaac,
     Joseph, Prince, Richard, Michael, Eric, Frank, Godfred, Ebenezer, Felix, Solomon, Jerome, Derrick, Bernard, Nii,
     Selorm, Elikem, Edem, Delali, Mawuli, Yao, Kwadwo, Akwasi, Fred, Kelvin`),
  L(`Ama, Akua, Abena, Afua, Yaa, Adjoa, Efua, Akosua, Esi, Aba, Araba, Ekua, Naa, Dede, Adwoa, Esinam, Dzifa, Enyonam,
     Mawusi, Selasi, Elinam, Abigail, Priscilla, Gifty, Comfort, Joyce, Mavis, Vida, Patience, Cynthia, Rita, Linda,
     Hannah, Sandra, Doris, Felicia, Philomena, Rebecca, Sarah, Eunice, Dani`),
  L(`Mensah, Owusu, Boateng, Asante, Osei, Agyeman, Appiah, Ofori, Darko, Amoah, Adjei, Opoku, Acheampong, Antwi,
     Asamoah, Bonsu, Danso, Frimpong, Gyamfi, Kyei, Ansah, Quaye, Tetteh, Addo, Lamptey, Quartey, Sowah, Aryee, Armah,
     Amponsah, Baah, Boakye, Donkor, Fosu, Kusi, Manu, Nyarko, Obeng, Oppong, Poku, Sarpong, Takyi, Twum, Yeboah, Agyei,
     Badu, Dapaah, Fordjour, Hammond, Kumi, Larbi, Nartey, Ocran, Pobee, Sackey, Tagoe, Wiredu, Adomako, Amankwah, Bekoe`));
def('ph', 'Philippines', 'Filipino',
  L(`Juan, Jose, Miguel, Gabriel, Rafael, Angelo, Carlo, Christian, Daniel, Emmanuel, Francis, Gerald, Ivan, Jerome, Joshua,
     Kenneth, Kevin, Lorenzo, Mark, Nathaniel, Paolo, Ramon, Ricardo, Rodel, Ronnie, Samuel, Vincent, Adrian, Benjamin,
     Dominic, Elijah, Jericho, Joaquin, Marco, Matteo, Nico, Paulo, Renzo, Santino, Tristan, Callum`),
  L(`Maria, Angel, Princess, Andrea, Bea, Camille, Danica, Erica, Grace, Hazel, Isabel, Jasmine, Joy, Kristine, Leah, Mae,
     Nicole, Patricia, Rose, Shaira, Trisha, Vanessa, Ysabel, Althea, Bianca, Carmela, Divina, Gianna, Joanna, Katrina,
     Lovely, Marites, Nathalie, Pia, Rhea, Sofia, Tala, Ligaya, Mayumi, Rosalie, Lorna`),
  L(`Santos, Reyes, Cruz, Bautista, Ocampo, Garcia, Mendoza, Torres, Tomas, Andrada, Castillo, Flores, Villanueva, Ramos,
     Castro, Rivera, Aquino, Navarro, Salazar, Mercado, Aguilar, Domingo, Dela Cruz, Del Rosario, Gonzales, Lopez, Manalo,
     Pascual, Panganiban, Macaraeg, Dimaculangan, Magbanua, Lacson, Soriano, Tolentino, Valdez, Villareal, Javier, Sison,
     Agbayani, Bagtas, Cabrera, Dizon, Enriquez, Fajardo, Galang, Hernandez, Ilagan, Jimenez, Lim, Mallari, Nepomuceno,
     Ong, Pangilinan, Quiambao, Roxas, Samonte, Tan, Umali, Yap, Zamora`));
def('ws', 'Samoa', 'Samoan',
  L(`Sione, Iosefa, Tavita, Fetu, Malo, Tasi, Ioane, Mikaele, Paulo, Petelo, Ropati, Sefo, Toa, Vaea, Afa, Iakopo, Kalolo,
     Lafaele, Manu, Matiu, Nofo, Peni, Sami, Solomona, Tevita, Tui, Viliamu, Aleki, Elisara, Isaia, Pita, Simi, Uelese,
     Levi, Faamanu, Lomasi, Taulua, Pouono, Mosese, Aperaamo, Falani`),
  L(`Lagi, Malia, Sina, Losa, Ana, Ela, Mele, Moana, Nia, Salote, Sefa, Tali, Telesia, Ula, Vai, Ofa, Pua, Sieni, Lusia,
     Masina, Ioana, Lupe, Alofa, Amelia, Elena, Iva, Lanuola, Lealofi, Pele, Rosa, Seini, Siala, Tausala, Teuila, Fiafia,
     Lose, Mata, Ruta, Taui, Leilani, Faith`),
  L(`Amosa, Leota, Fonoti, Tuiasosopo, Faleolo, Lemalu, Sapolu, Tuimavave, Aiono, Alofaituli, Ete, Fiso, Leilua, Lauina,
     Masoe, Mulitalo, Paepae, Pouono, Schuster, Seumalo, Soliai, Taufa, Tauiliili, Toleafoa, Tuala, Tufuga, Vaai, Vaifale,
     Afamasaga, Aumua, Fepuleai, Iosefo, Levave, Lui, Matagi, Meleisea, Nanai, Palelei, Penitani, Sio, Sopoaga, Taliaoa,
     Tamapua, Tanielu, Tavana, Tuisamoa, Ulugia, Vili, Fruean, Galuvao, Lealaiauloto, Moala, Peniamina, Salanoa, Taimalie,
     Toomalatai, Uele, Fuimaono, Leaupepe, Mamea`));

/** @type {Readonly<Record<string, { m:string[], f:string[], last:string[], lastF?:string[], adj:string, name:string }>>} */
export const NAME_POOLS = P;

/** Every code with a name pool, sorted (deterministic iteration). */
export const POOL_CODES = Object.keys(P).sort();

/**
 * Surnames strongly tied to real racing drivers, team bosses or other famous people. Generated names must never
 * use them (asserted by the seed test). Static names are left untouched.
 */
export const BANNED_SURNAMES = L(`Hamilton, Norris, Russell, Button, Mansell, Moss, Stewart, Coulthard, Brundle, Palmer,
  Surtees, Brabham, Webber, Ricciardo, Piastri, Senna, Prost, Lauda, Schumacher, Vettel, Alonso, Räikkönen, Häkkinen,
  Verstappen, Leclerc, Sainz, Pérez, Perez, Bottas, Rosberg, Hulkenberg, Hülkenberg, Ocon, Gasly, Albon, Tsunoda,
  Magnussen, Stroll, Zhou, Sargeant, Lawson, Bearman, Antonelli, Hadjar, Bortoleto, Colapinto, Doohan, Massa,
  Barrichello, Piquet, Fittipaldi, Villeneuve, Andretti, Fangio, Ascari, Loeb, Ogier, Rovanperä, Tänak, Neuville, Evans,
  Latvala, Grönholm, Mäkinen, McRae, Kankkunen, Vatanen, Mikkola, Blomqvist, Auriol, Sordo, Mikkelsen, Lappi, Suninen,
  Katsuta, Gittin, Forsberg, Aasbø, Deane, Tuerck, Tsuchiya, Taniguchi, Saito, Sato, Kobayashi, Nakajima, Kristensen,
  Ickx, Lotterer, Buemi, Hartley, Wolff, Horner, Vasseur, Haas, Toivonen, Hirvonen, Aaltonen, Kovalainen, Salo, Kubica,
  Kajetanowicz, Montoya, Rodríguez, Gutiérrez, Michelisz, Scheckter, Nkrumah, Annan, Essien, Tuilagi, Kopecký, Prokop,
  de Vries, Märtin, Østberg, Karthikeyan, Chandhok, Irvine, Jordan, Daly, Watson, Unser, Earnhardt, Petty, Busch,
  Newgarden, Castroneves, Kanaan, Nasr, Drugovich, Kipchoge, Bolt, Sabonis, Lewandowski, Vikander, Whitlam`);

/** WCAG-free helper: case-insensitive banned-surname check over every word group of a surname. */
export function isBannedSurname(last) {
  const lc = String(last).toLowerCase();
  return BANNED_SURNAMES.some((b) => b.toLowerCase() === lc);
}

// ---------------------------------------------------------------- nationality weights per discipline

const BASE_WEIGHT = 0.6;
const BOOSTS = {
  gp: { gb: 6, it: 5, de: 5, fr: 5, es: 4, nl: 3, br: 3, jp: 3, us: 3, au: 3, mx: 2, fi: 2, dk: 2, se: 2, ch: 2, at: 2, be: 2, ca: 2, nz: 2, pt: 2, ar: 1.5, cn: 2, in: 1.5, pl: 1.5, kr: 1.5 },
  endurance: { fr: 6, gb: 6, de: 5, it: 4, us: 4, jp: 4, dk: 3, nl: 3, be: 3, ch: 3, at: 3, br: 3, pt: 2, es: 2, au: 2, cz: 2, pl: 2, se: 2, no: 2, nz: 2 },
  rally: { fi: 8, no: 6, se: 6, ee: 6, fr: 6, es: 5, gb: 5, ie: 4, be: 3, pl: 3, cz: 3, pt: 3, it: 3, de: 2, nz: 3, ar: 2, za: 2, ke: 2, jp: 2, lt: 2, hu: 2 },
  touring: { gb: 7, de: 6, se: 6, au: 6, ar: 6, cn: 6, hu: 3, nl: 3, be: 3, it: 3, es: 3, fr: 3, jp: 3, pt: 3, us: 2, dk: 2, br: 3, cz: 2 },
  drift: { jp: 8, us: 7, ie: 6, nz: 6, pl: 6, lt: 6, no: 3, se: 2, gb: 3, au: 3, kr: 3, ph: 2, za: 2, ee: 2, fi: 2, de: 2 },
};

/** NATIONALITY_WEIGHTS[discipline][code] → weight (every pool code present, sorted keys). */
export const NATIONALITY_WEIGHTS = Object.fromEntries(Object.entries(BOOSTS).map(([d, boosts]) => [
  d, Object.fromEntries(POOL_CODES.map((c) => [c, boosts[c] ?? BASE_WEIGHT])),
]));

/** Weighted nationality draw for a discipline (one draw). */
export function pickNationality(rng, discipline) {
  const w = NATIONALITY_WEIGHTS[discipline] ?? NATIONALITY_WEIGHTS.gp;
  return weightedPick(rng, POOL_CODES, (c) => w[c]);
}

// ---------------------------------------------------------------- gender lookup

/**
 * Hand-checked gender of every first name used by the static data (drivers and co-drivers).
 * Ambiguous names were assigned once here and are final (they drive pronoun slots in the news).
 */
export const GENDER_OVERRIDES = Object.freeze({
  // Solaris GP
  Matteo: 'm', Elin: 'f', Harrison: 'm', Naomi: 'f', Milo: 'm', Ruben: 'm', 'Théo': 'm', Kenji: 'm', Felix: 'm',
  Jonas: 'm', Sven: 'm', Isla: 'f', Haruto: 'm', Diego: 'm', Cole: 'm', Marcus: 'm', Pieter: 'm', Aleksi: 'm',
  Iker: 'm', 'Tomás': 'm', Bram: 'm', Toby: 'm', Dante: 'm', Casey: 'm', Lena: 'f', Oskar: 'm', Flynn: 'm', Tama: 'm',
  'Émile': 'm', Sadie: 'f', Louka: 'm', Finn: 'm',
  // Horizon endurance
  Alessio: 'm', Bastian: 'm', Owen: 'm', Sofie: 'f', Lukas: 'm', Mateus: 'm', Archie: 'm', Priya: 'f', Youssef: 'm',
  Rin: 'f', Noel: 'm', Callum: 'm', Grant: 'm', Dani: 'f', Marco: 'm', Birta: 'f', Emil: 'm', Karel: 'm', 'Élodie': 'f',
  Hugo: 'm', Rosalind: 'f', Jack: 'm', Mia: 'f', Levi: 'm', Connor: 'm', Tobias: 'm', Yuki: 'm', Paloma: 'f', Grace: 'f',
  Freddie: 'm', Nadia: 'f', Jesper: 'm', Kane: 'm', 'Ana Beatriz': 'f', Ola: 'm',
  // Ridgeline rally drivers
  Aino: 'f', Henrik: 'm', Rui: 'm', Kagiso: 'm', Cian: 'm', Reuben: 'm', 'Nicolás': 'm', Marek: 'm', Colton: 'm',
  'Étienne': 'm', Arjun: 'm', Brian: 'm', Lachlan: 'm',
  // Ridgeline co-drivers
  Petra: 'f', Marc: 'm', Ida: 'f', Joana: 'f', Werner: 'm', Roisin: 'f', Valentina: 'f', Ania: 'f', Briana: 'f',
  'Maëlle': 'f', Simran: 'f', Faith: 'f', Ruby: 'f',
});

/** Gender of a first name: overrides, then the nationality's pool, then every pool; default 'm'. */
export function genderOfFirstName(first, nationality) {
  if (GENDER_OVERRIDES[first]) return GENDER_OVERRIDES[first];
  const own = P[nationality];
  if (own) {
    if (own.m.includes(first)) return 'm';
    if (own.f.includes(first)) return 'f';
  }
  for (const c of POOL_CODES) {
    if (P[c].m.includes(first)) return 'm';
    if (P[c].f.includes(first)) return 'f';
  }
  return 'm';
}

// ---------------------------------------------------------------- name drawing

const PARTICLES = new Set(['van', 'von', 'de', 'der', 'den', 'da', 'das', 'dos', 'del', 'della', 'di', 'du', 'le', 'la', 'ter', 'te', 'ó', "o'", 'ait', 'el', 'dela']);

/**
 * Splits a full name into { first, last }: the surname starts at the first lowercase particle
 * ('Pieter van Dam' → 'Pieter' / 'van Dam'), otherwise it is the final word ('Ana Beatriz Souza' → 'Ana Beatriz' / 'Souza').
 * 'Grant Whitlock Sr.' keeps the suffix with the surname.
 */
export function splitName(full) {
  const parts = String(full).trim().split(/\s+/);
  if (parts.length === 1) return { first: parts[0], last: '' };
  let lastIdx = parts.length - 1;
  if (/^(Sr|Jr)\.?$|^(II|III|IV)$/.test(parts[lastIdx]) && parts.length > 2) lastIdx -= 1;
  for (let i = 1; i < lastIdx; i++) {
    if (PARTICLES.has(parts[i].toLowerCase()) && parts[i] === parts[i].toLowerCase()) { lastIdx = i; break; }
  }
  return { first: parts.slice(0, lastIdx).join(' '), last: parts.slice(lastIdx).join(' ') };
}

const takenHas = (taken, name) => !!taken && (typeof taken.has === 'function' ? taken.has(name) : !!taken[name]);

/**
 * Draws a universe-unique name from a nationality pool.
 * Collisions are re-drawn up to 10 times; after that a middle initial is added (deterministically).
 * Does NOT add the result to `taken` (callers do, once they keep the person).
 * @returns {{ first:string, last:string, name:string }}
 */
export function drawName(rng, nationality, gender, taken) {
  const pool = P[nationality] ?? P.gb;
  const firsts = gender === 'f' ? pool.f : pool.m;
  const lasts = gender === 'f' && pool.lastF ? pool.lastF : pool.last;
  let first = '';
  let last = '';
  for (let attempt = 0; attempt <= 10; attempt++) {
    first = pick(rng, firsts);
    last = pick(rng, lasts);
    const name = `${first} ${last}`;
    if (!takenHas(taken, name)) return { first, last, name };
  }
  const letters = 'ABCDEFGHIJKLMNOPRSTVW';
  const start = randInt(rng, 0, letters.length - 1);
  for (let k = 0; k < letters.length * 4; k++) {
    const initial = letters[(start + k) % letters.length];
    const suffix = k < letters.length ? '' : String(Math.floor(k / letters.length) + 1);
    const withInitial = `${first} ${initial}.${suffix ? ` ${suffix}` : ''}`;
    const name = `${withInitial} ${last}`;
    if (!takenHas(taken, name)) return { first, last, name };
  }
  throw new Error(`drawName: exhausted names for ${nationality}/${gender}`);
}
