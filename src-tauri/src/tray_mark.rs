//! The tray icon: the small "ring and line" mark in the palette the main window sends (trayPalette in
//! src/shared/lib/appearance.ts). The mark is drawn by hand for 16, 24 and 32 px, where the thin ring of
//! the big icon disappears; from 48 px on it is the big icon.
use serde::{Deserialize, Serialize};
use tauri::image::Image;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Palette {
    #[default]
    Yellow,
    Scarlet,
    Violet,
}

/// The mark drawn for the size the tray shows (tray_px), or the next larger one, up to 48 px
pub fn image(palette: Palette, tray_px: i32) -> Image<'static> {
    use tauri::include_image;
    match (palette, tray_px) {
        (Palette::Yellow, ..=16) => include_image!("icons/tray/yellow-16.png"),
        (Palette::Yellow, ..=24) => include_image!("icons/tray/yellow-24.png"),
        (Palette::Yellow, ..=32) => include_image!("icons/tray/yellow-32.png"),
        (Palette::Yellow, _) => include_image!("icons/tray/yellow-48.png"),
        (Palette::Scarlet, ..=16) => include_image!("icons/tray/scarlet-16.png"),
        (Palette::Scarlet, ..=24) => include_image!("icons/tray/scarlet-24.png"),
        (Palette::Scarlet, ..=32) => include_image!("icons/tray/scarlet-32.png"),
        (Palette::Scarlet, _) => include_image!("icons/tray/scarlet-48.png"),
        (Palette::Violet, ..=16) => include_image!("icons/tray/violet-16.png"),
        (Palette::Violet, ..=24) => include_image!("icons/tray/violet-24.png"),
        (Palette::Violet, ..=32) => include_image!("icons/tray/violet-32.png"),
        (Palette::Violet, _) => include_image!("icons/tray/violet-48.png"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PALETTES: [Palette; 3] = [Palette::Yellow, Palette::Scarlet, Palette::Violet];

    #[test]
    fn the_drawn_size_is_the_one_the_tray_shows_or_the_next_larger_up_to_48() {
        for (tray_px, drawn) in [(12, 16), (16, 16), (17, 24), (20, 24), (24, 24), (25, 32), (32, 32), (33, 48), (40, 48), (48, 48), (64, 48)] {
            for palette in PALETTES {
                let mark = image(palette, tray_px);
                assert_eq!((mark.width(), mark.height()), (drawn, drawn), "{palette:?} at {tray_px} px");
            }
        }
    }

    #[test]
    fn each_palette_has_its_own_mark() {
        for tray_px in [16, 24, 32, 48] {
            let [yellow, scarlet, violet] = PALETTES.map(|p| image(p, tray_px).rgba().to_vec());
            assert!(yellow != scarlet && scarlet != violet && violet != yellow, "{tray_px} px");
        }
    }

    #[test]
    fn the_palette_comes_from_the_page_by_name() {
        let names: Vec<Palette> = serde_json::from_str(r#"["yellow","scarlet","violet"]"#).unwrap();
        assert_eq!(names, PALETTES);
        assert!(serde_json::from_str::<Palette>(r#""green""#).is_err());
    }
}
