import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// The Open button: a photo from Photos (the original: ProRAW stays RAW,
/// HDR HEIC keeps its gain map) or from Files.
final class PhotoPicker: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate {
    private let onPick: (URL) -> Void
    private let onError: (String) -> Void
    init(onPick: @escaping (URL) -> Void, onError: @escaping (String) -> Void) {
        self.onPick = onPick
        self.onError = onError
    }

    /// Asks Photos or Files, from `controller`; `anchor` (points in its view)
    /// places the choice on iPad.
    func present(from controller: UIViewController, anchor: CGRect) {
        let choice = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
        choice.addAction(UIAlertAction(title: "Photos", style: .default) { [weak self, weak controller] _ in
            guard let self, let controller else { return }
            controller.present(self.photosPicker(), animated: true)
        })
        choice.addAction(UIAlertAction(title: "Files", style: .default) { [weak self, weak controller] _ in
            guard let self, let controller else { return }
            controller.present(self.filesPicker(), animated: true)
        })
        choice.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        choice.popoverPresentationController?.sourceView = controller.view
        choice.popoverPresentationController?.sourceRect = anchor
        controller.present(choice, animated: true)
    }

    private func photosPicker() -> PHPickerViewController {
        var config = PHPickerConfiguration()
        config.filter = .images
        config.selectionLimit = 1
        // The file as it is in the library: no JPEG conversion.
        config.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        return picker
    }

    private func filesPicker() -> UIDocumentPickerViewController {
        let types = PhotoFormats.extensions.compactMap { UTType(filenameExtension: $0) } + [.image]
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        picker.delegate = self
        return picker
    }

    // MARK: PHPickerViewControllerDelegate
    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let provider = results.first?.itemProvider else { return }
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        // The RAW when there is one (ProRAW, or RAW+JPEG), else the photo as stored.
        guard let type = types.first(where: { $0.conforms(to: .rawImage) }) ?? types.first(where: { $0.conforms(to: .image) })
        else { onError("This item isn’t a photo RawRush can open."); return }
        let ext = type.preferredFilenameExtension ?? "jpg"
        let name = "\(provider.suggestedName ?? "Photo").\(ext)"
        provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { [weak self] url, error in
            // `url` is deleted when this returns: copy it first.
            let copy = url.flatMap { PhotoImports.copy($0, named: name) }
            DispatchQueue.main.async {
                guard let self else { return }
                if let copy { self.onPick(copy) } else { self.onError(error?.localizedDescription ?? "The photo couldn’t be loaded.") }
            }
        }
    }

    // MARK: UIDocumentPickerDelegate
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return }
        if let copy = PhotoImports.copy(url) { onPick(copy) } else { onError("The file couldn’t be opened.") }
    }
}
