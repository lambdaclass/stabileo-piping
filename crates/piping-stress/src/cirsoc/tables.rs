//! Geographic lookups from the published city and department tables.

/// INPRES-CIRSOC 103-I (2018), Annex A, pp. 22–26. Each row holds departments
/// at one zone within a province. A split department appears in each listed zone.
const DEPARTMENTS: &[(&str, u8, &[&str])] = &[
    (
        "Chubut",
        0,
        &[
            "Gastre",
            "Telsen",
            "Biedma",
            "Paso de los Indios",
            "Mártires",
            "Gaiman",
            "Rawson",
            "Florentino Ameghino",
            "Sarmiento",
            "Escalante",
        ],
    ),
    (
        "Chubut",
        1,
        &[
            "Cushamen",
            "Futaleufú",
            "Languiñeo",
            "Tehuelches",
            "Río Senguer",
        ],
    ),
    ("Chubut", 2, &["Cushamen", "Futaleufú"]),
    ("Mendoza", 1, &["Malargüe"]),
    (
        "Mendoza",
        2,
        &["La Paz", "San Rafael", "Gral Alvear", "Malargüe"],
    ),
    (
        "Mendoza",
        3,
        &[
            "Lavalle",
            "Tupungato",
            "Rivadavia",
            "Santa Rosa",
            "La Paz",
            "Tunuyán",
            "San Carlos",
            "San Rafael",
        ],
    ),
    (
        "Mendoza",
        4,
        &[
            "Las Heras",
            "Lavalle",
            "Capital",
            "Godoy Cruz",
            "Luján de Cuyo",
            "Guaymallén",
            "Maipú",
            "San Martín",
            "Junín",
        ],
    ),
    (
        "Neuquén",
        1,
        &[
            "Pehuenches",
            "Añelo",
            "Zapala",
            "Confluencia",
            "Catán Lil",
            "Picú Leufú",
            "Collón Curá",
        ],
    ),
    (
        "Neuquén",
        2,
        &[
            "Minas",
            "Chos Malal",
            "Ñorquín",
            "Loncopué",
            "Picunches",
            "Aluminé",
            "Huiliches",
            "Lácar",
            "Los Lagos",
        ],
    ),
    (
        "Río Negro",
        0,
        &[
            "Gral. Roca",
            "El Cuy",
            "Avellaneda",
            "Pichi Mahuida",
            "Conesa",
            "25 de Mayo",
            "9 de Julio",
            "Valcheta",
            "San Antonio",
            "Adolfo Alsina",
        ],
    ),
    (
        "Río Negro",
        1,
        &[
            "Gral. Roca",
            "El Cuy",
            "Pilcaniyeu",
            "25 de Mayo",
            "Ñorquinco",
        ],
    ),
    ("Río Negro", 2, &["Pilcaniyeu", "Bariloche", "Ñorquinco"]),
    ("Salta", 1, &["Rivadavia"]),
    (
        "Salta",
        2,
        &[
            "Santa Victoria",
            "Iruya",
            "Orán",
            "Gral. José de San Martín",
            "Rivadavia",
            "Los Andes",
            "La Poma",
            "Rosario de Lerma",
            "Anta",
            "Cachi",
            "Molinos",
            "San Carlos",
            "La Viña",
            "Guachipas",
            "Cafayate",
            "Candelaria",
            "Rosario de la Frontera",
        ],
    ),
    (
        "Salta",
        3,
        &[
            "Orán",
            "Rosario de Lerma",
            "La Caldera",
            "Gral. Güemes",
            "Anta",
            "Chicoana",
            "Cerrillos",
            "La Capital",
            "La Viña",
            "Guachipas",
            "Metán",
        ],
    ),
    ("Santa Cruz", 0, &["Deseado", "Magallanes", "Corpen Aike"]),
    (
        "Santa Cruz",
        1,
        &[
            "Lago Buenos Aires",
            "Río Chico",
            "Lago Argentino",
            "Güer Aike",
        ],
    ),
    ("Tierra del Fuego", 1, &["Río Grande", "Ushuaia"]),
    ("Tierra del Fuego", 2, &["Río Grande", "Ushuaia"]),
    ("Tierra del Fuego", 3, &["Río Grande", "Ushuaia"]),
];

/// INPRES-CIRSOC 103-I (2018), Annex A. Resolve a department wholly within one
/// zone. Split departments need a project-specific zone from the map.
pub fn seismic_zone(province: &str, department: &str) -> Result<u8, String> {
    let province_key = name_key(province);
    let province_key = match province_key.as_str() {
        "tierra del fuego antartida e islas del atlantico sur" => "tierra del fuego",
        other => other,
    };
    let department_key = name_key(department);
    let mut zones = DEPARTMENTS.iter().filter_map(|(name, zone, departments)| {
        (name_key(name) == province_key
            && departments
                .iter()
                .any(|name| name_key(name) == department_key))
        .then_some(*zone)
    });
    match (zones.next(), zones.next()) {
        (Some(zone), None) => Ok(zone),
        (Some(_), Some(_)) => Err(format!(
            "{department}, {province} spans multiple INPRES-CIRSOC 103-I Annex A zones; enter the site's zone"
        )),
        _ => Err(format!(
            "{department}, {province} is unavailable in this INPRES-CIRSOC 103-I Annex A lookup; enter the site's zone"
        )),
    }
}

/// CIRSOC 102 (2025), Fig. 1.5-1D city table, p. 23. Columns are risk
/// categories I, II, and III/IV. Values are in m/s.
const CITY_SPEEDS: &[(&str, [f64; 3])] = &[
    ("Bahía Blanca", [62.8, 67.4, 72.2]),
    ("Bariloche", [52.5, 56.3, 60.4]),
    ("Buenos Aires", [51.4, 55.1, 59.1]),
    ("Catamarca", [49.1, 52.7, 56.5]),
    ("Comodoro Rivadavia", [77.1, 82.7, 88.7]),
    ("Córdoba", [51.4, 55.1, 59.1]),
    ("Corrientes", [52.5, 56.3, 60.4]),
    ("Formosa", [51.4, 55.1, 59.1]),
    ("La Plata", [52.5, 56.3, 60.4]),
    ("La Rioja", [50.3, 53.9, 57.8]),
    ("Mar del Plata", [58.3, 62.5, 67.0]),
    ("Mendoza", [44.6, 47.8, 51.2]),
    ("Neuquén", [54.8, 58.8, 63.0]),
    ("Paraná", [59.4, 63.7, 68.3]),
    ("Posadas", [51.4, 55.1, 59.1]),
    ("Rawson", [68.5, 73.5, 78.8]),
    ("Resistencia", [51.4, 55.1, 59.1]),
    ("Río Gallegos", [68.5, 73.5, 78.8]),
    ("Rosario", [57.1, 61.2, 65.7]),
    ("Salta", [40.0, 42.9, 46.0]),
    ("San Juan", [45.7, 49.0, 52.5]),
    ("San Luis", [51.4, 55.1, 59.1]),
    ("San Miguel de Tucumán", [45.7, 49.0, 52.5]),
    ("San Salvador de Jujuy", [38.8, 41.6, 44.7]),
    ("Santa Fe", [58.3, 62.5, 67.0]),
    ("Santa Rosa", [57.1, 61.2, 65.7]),
    ("Santiago del Estero", [49.1, 52.7, 56.5]),
    ("Ushuaia", [68.5, 73.5, 78.8]),
    ("Viedma", [68.5, 73.5, 78.8]),
];

pub(super) fn city_speeds(city: &str) -> Option<[f64; 3]> {
    let key = name_key(city);
    CITY_SPEEDS
        .iter()
        .find(|(name, _)| name_key(name) == key)
        .map(|(_, speeds)| *speeds)
}

fn name_key(name: &str) -> String {
    name.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .flat_map(char::to_lowercase)
        .filter_map(|c| match c {
            'á' => Some('a'),
            'é' => Some('e'),
            'í' => Some('i'),
            'ó' => Some('o'),
            'ú' | 'ü' => Some('u'),
            'ñ' => Some('n'),
            '.' | ',' => None,
            other => Some(other),
        })
        .collect()
}
