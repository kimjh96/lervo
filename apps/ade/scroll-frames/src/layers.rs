use objc2::rc::Retained;
use objc2_app_kit::NSView;
use objc2_quartz_core::CALayer;

/// The name WebKit gives the layer whose bounds stand where its page is scrolled.
const SCROLLED: &str = "scroll container";

/// The places of a webview's scrolled layers. One scroll moves one of them.
pub(crate) struct Scrollers {
    layers: Vec<(Retained<CALayer>, f64)>,
    moving: Option<usize>,
}

impl Scrollers {
    pub(crate) fn of(web_view: &NSView) -> Self {
        let mut layers = Vec::new();
        let mut below: Vec<_> = web_view.layer().into_iter().collect();
        while let Some(layer) = below.pop() {
            #[allow(
                unsafe_code,
                reason = "the binding cannot tell who else holds the array"
            )]
            // SAFETY: WebKit changes the tree on the main thread, where every caller is, and the
            // array is walked before the main thread does anything else.
            if let Some(inner) = unsafe { layer.sublayers() } {
                below.extend(inner.iter());
            }
            if layer
                .name()
                .is_some_and(|name| name.to_string() == SCROLLED)
            {
                let top = layer.bounds().origin.y;
                layers.push((layer, top));
            }
        }
        Self {
            layers,
            moving: None,
        }
    }

    /// Where the layer that this scroll moves stands; before one has moved, no place is known.
    pub(crate) fn top(&mut self) -> Option<f64> {
        if self.moving.is_none() {
            self.moving = self
                .layers
                .iter()
                .position(|(layer, began)| (layer.bounds().origin.y - began).abs() > f64::EPSILON);
        }
        self.moving
            .and_then(|at| self.layers.get(at))
            .map(|(layer, _)| layer.bounds().origin.y)
    }
}
