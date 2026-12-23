class Orders
  def total(ids)
    orders = Order.where(id: ids)
    orders.sum { |o| o.items.count }
  end
end
