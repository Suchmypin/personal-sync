import UIKit

// Lucide 24 × 24 paths, ISC license. The app uses the same icons from lucide-react-native.
enum LocalSyncIcon: Equatable {
    case upload, copy, close, circleCheck, circleAlert, info, fileText, chevronLeft, chevronRight

    static func image(_ icon: Self, size: CGFloat) -> UIImage {
        let path = UIBezierPath()
        func line(_ points: [(CGFloat, CGFloat)]) {
            guard let start = points.first else { return }
            path.move(to: CGPoint(x: start.0, y: start.1))
            for (x, y) in points.dropFirst() { path.addLine(to: CGPoint(x: x, y: y)) }
        }

        switch icon {
        case .upload:
            line([(12, 3), (12, 15)])
            line([(17, 8), (12, 3), (7, 8)])
            line([(21, 15), (21, 19)])
            path.addQuadCurve(to: CGPoint(x: 19, y: 21), controlPoint: CGPoint(x: 21, y: 21))
            path.addLine(to: CGPoint(x: 5, y: 21))
            path.addQuadCurve(to: CGPoint(x: 3, y: 19), controlPoint: CGPoint(x: 3, y: 21))
            path.addLine(to: CGPoint(x: 3, y: 15))
        case .copy:
            path.append(UIBezierPath(roundedRect: CGRect(x: 8, y: 8, width: 14, height: 14), cornerRadius: 2))
            path.move(to: CGPoint(x: 4, y: 16))
            path.addQuadCurve(to: CGPoint(x: 2, y: 14), controlPoint: CGPoint(x: 2, y: 16))
            path.addLine(to: CGPoint(x: 2, y: 4))
            path.addQuadCurve(to: CGPoint(x: 4, y: 2), controlPoint: CGPoint(x: 2, y: 2))
            path.addLine(to: CGPoint(x: 14, y: 2))
            path.addQuadCurve(to: CGPoint(x: 16, y: 4), controlPoint: CGPoint(x: 16, y: 2))
        case .close:
            line([(18, 6), (6, 18)])
            line([(6, 6), (18, 18)])
        case .chevronLeft:
            line([(15, 18), (9, 12), (15, 6)])
        case .chevronRight:
            line([(9, 18), (15, 12), (9, 6)])
        case .fileText:
            line([(6, 22), (18, 22)])
            path.addQuadCurve(to: CGPoint(x: 20, y: 20), controlPoint: CGPoint(x: 20, y: 22))
            path.addLine(to: CGPoint(x: 20, y: 8))
            path.addQuadCurve(to: CGPoint(x: 19.3, y: 6.3), controlPoint: CGPoint(x: 20, y: 7))
            path.addLine(to: CGPoint(x: 15.7, y: 2.7))
            path.addQuadCurve(to: CGPoint(x: 14, y: 2), controlPoint: CGPoint(x: 15, y: 2))
            path.addLine(to: CGPoint(x: 6, y: 2))
            path.addQuadCurve(to: CGPoint(x: 4, y: 4), controlPoint: CGPoint(x: 4, y: 2))
            path.addLine(to: CGPoint(x: 4, y: 20))
            path.addQuadCurve(to: CGPoint(x: 6, y: 22), controlPoint: CGPoint(x: 4, y: 22))
            path.close()
            line([(14, 2), (14, 7)])
            path.addQuadCurve(to: CGPoint(x: 15, y: 8), controlPoint: CGPoint(x: 14, y: 8))
            path.addLine(to: CGPoint(x: 20, y: 8))
            line([(10, 9), (8, 9)])
            line([(16, 13), (8, 13)])
            line([(16, 17), (8, 17)])
        case .circleCheck, .circleAlert, .info:
            path.append(UIBezierPath(ovalIn: CGRect(x: 2, y: 2, width: 20, height: 20)))
            if icon == .circleCheck {
                line([(16, 9), (10.5, 14.5), (8, 12)])
            } else if icon == .circleAlert {
                line([(12, 8), (12, 12)])
                line([(12, 16), (12.01, 16)])
            } else {
                line([(12, 16), (12, 12)])
                line([(12, 8), (12.01, 8)])
            }
        }
        path.lineWidth = 2
        path.lineJoinStyle = .round
        path.lineCapStyle = .round
        return UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { output in
            output.cgContext.scaleBy(x: size / 24, y: size / 24)
            UIColor.black.setStroke()
            path.stroke()
        }.withRenderingMode(.alwaysTemplate)
    }
}
