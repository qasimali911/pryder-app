import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A draggable emergency control. Position is stored as a normalized screen
/// coordinate so it remains usable across different screen sizes/orientations.
class DraggableSosButton extends StatefulWidget {
  const DraggableSosButton({super.key, required this.onPressed, this.storageKey = 'pryder_sos_position'});
  final VoidCallback onPressed;
  final String storageKey;

  @override
  State<DraggableSosButton> createState() => _DraggableSosButtonState();
}

class _DraggableSosButtonState extends State<DraggableSosButton> {
  static const double _size = 68;
  double? _leftRatio;
  double? _topRatio;
  bool _dragged = false;

  @override
  void initState() {
    super.initState();
    _loadPosition();
  }

  Future<void> _loadPosition() async {
    final prefs = await SharedPreferences.getInstance();
    if (!mounted) return;
    setState(() {
      _leftRatio = prefs.getDouble('${widget.storageKey}_x');
      _topRatio = prefs.getDouble('${widget.storageKey}_y');
    });
  }

  Future<void> _savePosition(double left, double top, double maxLeft, double maxTop) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setDouble('${widget.storageKey}_x', maxLeft <= 0 ? 0 : left / maxLeft);
    await prefs.setDouble('${widget.storageKey}_y', maxTop <= 0 ? 0 : top / maxTop);
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, constraints) {
    final double maxLeft = (constraints.maxWidth - _size).clamp(0.0, double.infinity).toDouble();
    final double maxTop = (constraints.maxHeight - _size).clamp(0.0, double.infinity).toDouble();
    final double left = ((_leftRatio ?? 1.0) * maxLeft).clamp(0.0, maxLeft).toDouble();
    final double top = ((_topRatio ?? 0.72) * maxTop).clamp(0.0, maxTop).toDouble();
    return Stack(children: [
      Positioned(left: left, top: top, child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onPanStart: (_) => _dragged = true,
        onPanUpdate: (details) {
          final double nextLeft = (left + details.delta.dx).clamp(0.0, maxLeft).toDouble();
          final double nextTop = (top + details.delta.dy).clamp(0.0, maxTop).toDouble();
          setState(() {
            _leftRatio = maxLeft == 0 ? 0 : nextLeft / maxLeft;
            _topRatio = maxTop == 0 ? 0 : nextTop / maxTop;
          });
        },
        onPanEnd: (_) {
          final x = (_leftRatio ?? 1) * maxLeft;
          final y = (_topRatio ?? .72) * maxTop;
          _savePosition(x, y, maxLeft, maxTop);
          // Pan recognizer wins over tap when the user actually drags.
          Future<void>.delayed(const Duration(milliseconds: 180), () { _dragged = false; });
        },
        onPanCancel: () { _dragged = false; },
        onTap: () { if (!_dragged) widget.onPressed(); },
        child: Tooltip(message: 'Drag to move · Tap to send SOS', child: Container(
          width: _size, height: _size,
          decoration: BoxDecoration(color: Colors.red.shade700, shape: BoxShape.circle,
            border: Border.all(color: Colors.white, width: 2),
            boxShadow: const [BoxShadow(color: Colors.black45, blurRadius: 10, offset: Offset(0, 3))]),
          child: const Column(mainAxisAlignment: MainAxisAlignment.center, children: [
            Icon(Icons.sos, color: Colors.white, size: 27),
            Text('SOS', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w900, fontSize: 12)),
          ]),
        )),
      )),
    ]);
  });
}
